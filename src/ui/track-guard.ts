import { getCurrentTrack, getRepeatMode, onHostTrackChange, playTrackById, setRepeatMode } from '../pulsesync'
import { uiState } from './state'
import { showToast } from './toast'
import { updateHeaderTrack } from './header'
import { dlog, dwarn } from '../log'
import { t } from '../i18n'

let active = false
let guardedTrackId = ''
// Песня, которую включили из «Мои тексты»: когда плеер перейдёт на неё, окно покажет её меню, а не закроется.
let pendingTrackId = ''
let repeatWasChanged = false
let previousRepeat: string | undefined
let unsubscribe: (() => void) | null = null

const REPEAT_RESTORE_KEY = 'hokensync-repeat-restore'

// Прежний режим повтора помним на диске: если приложение закроют при открытом HokenSync,
// stopTrackGuard не успеет его вернуть, и повтор «один трек» остался бы у всех песен.
function rememberRepeat(mode: string | undefined): void {
    try {
        localStorage.setItem(REPEAT_RESTORE_KEY, JSON.stringify({ mode: mode ?? 'none' }))
    } catch {
        // Хранилище недоступно: режим вернётся только при обычном закрытии окна.
    }
}

function forgetRepeat(): void {
    try {
        localStorage.removeItem(REPEAT_RESTORE_KEY)
    } catch {
        // Нечего чистить.
    }
}

// Окно закрыли и вернули прежний режим, но плеер мог не успеть его принять (например, приложение закрывается прямо сейчас:
// аддон выгружают и окно закрывается само). Поэтому запись на диске живёт ещё FORGET_DELAY_MS: если приложение закроется раньше,
// при следующем запуске режим вернётся из неё.
const FORGET_DELAY_MS = 15_000
let forgetTimer = 0

function scheduleForgetRepeat(): void {
    window.clearTimeout(forgetTimer)
    forgetTimer = window.setTimeout(() => {
        // Окно открыли заново: запись уже новая, её трогать нельзя.
        if (!active) forgetRepeat()
    }, FORGET_DELAY_MS)
}

// Приложение закрывают при открытом HokenSync: возвращаем режим, пока страница не выгрузилась.
// Запись на диске не трогаем: если плеер не успел сохранить режим, при следующем запуске он вернётся оттуда.
window.addEventListener('pagehide', () => {
    if (active && repeatWasChanged && getRepeatMode() === 'one') {
        setRepeatMode(previousRepeat ?? 'none')
    }
})

function readTrackId(value: unknown): string | null {
    const item = value as {
        entity?: {
            data?: { meta?: { id?: unknown } }
            entityData?: { meta?: { id?: unknown } }
        }
    } | undefined

    const id = item?.entity?.data?.meta?.id ?? item?.entity?.entityData?.meta?.id

    return id === undefined || id === null ? null : String(id)
}

function handleEntityChange(value: unknown): void {
    if (!active || !uiState.overlay) return

    const id = readTrackId(value) ?? getCurrentTrack()?.id

    if (!id || id === guardedTrackId) return

    dlog(`[HokenSync] Плеер перешёл на песню ${id}: ждали ${pendingTrackId || '—'}, было ${guardedTrackId || '—'}`)

    // Включили из «Мои тексты»: остаёмся в окне и показываем меню новой песни.
    if (pendingTrackId && id === pendingTrackId) {
        pendingTrackId = ''
        guardedTrackId = id
        switchToTrack(id)
        return
    }

    pendingTrackId = ''

    const hadDraft =
        uiState.currentMode === 'sync' ||
        uiState.currentMode === 'review' ||
        uiState.currentMode === 'review-break'

    // Позицию старого трека на новый возвращать нельзя, паузу превью не запускаем.
    uiState.playbackControlActive = false
    uiState.currentMode = 'text'

    uiState.navigation.closeEditor()

    showToast(
        'Трек сменился',
        'warning',
        hadDraft ? 'HokenSync закрыт, разметка сохранена в черновике.' : 'HokenSync закрыт.',
    )
}

// Пока окно открыто: повтор «один трек» и слежение за сменой песни.
export function startTrackGuard(): void {
    guardedTrackId = uiState.currentTrack?.id ?? ''

    if (active) return

    active = true
    window.clearTimeout(forgetTimer)

    const mode = getRepeatMode()

    if (mode !== 'one') {
        previousRepeat = mode
        repeatWasChanged = true
        rememberRepeat(mode)
        setRepeatMode('one')
    }

    try {
        // Следим за сменой трека через событие плеера PulseSync.
        const stop = onHostTrackChange((track) => {
            if (track) handleEntityChange({ entity: { data: { meta: { id: track.id } } } })
        })

        if (stop) unsubscribe = stop
    } catch (error) {
        dwarn('[HokenSync] Не удалось подписаться на смену трека:', error)
    }
}

export function stopTrackGuard(): void {
    if (!active) return

    active = false

    unsubscribe?.()
    unsubscribe = null
    pendingTrackId = ''

    // Возвращаем прежний режим, только если пользователь сам не поменял его за это время.
    if (repeatWasChanged && getRepeatMode() === 'one') {
        setRepeatMode(previousRepeat ?? 'none')
    }

    // Режим возвращён (или пользователь сам его поменял), но запись стираем не сразу, см. scheduleForgetRepeat.
    if (repeatWasChanged) scheduleForgetRepeat()

    repeatWasChanged = false
    previousRepeat = undefined
}


// При запуске: прошлый раз приложение закрыли при открытом HokenSync, и повтор «один трек» остался.
// Плеер готов не сразу, поэтому пробуем несколько раз; режим, который пользователь поменял сам, не трогаем.
// Возвращает функцию отключения: отложенные попытки отменяются.
export function restoreRepeatAfterUnexpectedClose(): () => void {
    let previous: string

    try {
        const saved = localStorage.getItem(REPEAT_RESTORE_KEY)

        if (!saved) return () => {}

        previous = (JSON.parse(saved) as { mode?: string }).mode ?? 'none'
    } catch {
        forgetRepeat()
        return () => {}
    }

    // Плеер готов не сразу: пробуем дольше (до полутора минут), в журнал пишем, что видим.
    const delays = [1000, 3000, 6000, 12000, 25000, 45000, 90000]

    let timer = 0

    const attempt = (index: number): void => {
        // Окно HokenSync уже открыто в этом запуске: повтор «один трек» сейчас нужен, запись обновится при закрытии.
        if (active) return

        const current = getRepeatMode()

        dlog(`[HokenSync] Повтор после закрытия: попытка ${index + 1}, сейчас «${current ?? 'не известен'}», нужно вернуть «${previous}»`)

        if (current === 'one') {
            setRepeatMode(previous)
            forgetRepeat()
            dlog(`[HokenSync] Повтор «один трек» снят, возвращено «${previous}»`)
            return
        }

        if (index + 1 < delays.length) {
            timer = window.setTimeout(() => attempt(index + 1), delays[index + 1] - delays[index])
        } else {
            // Режим так и не стал «один трек»: его вернули или поменяли сами. Запись больше не нужна.
            forgetRepeat()
        }
    }

    timer = window.setTimeout(() => attempt(0), delays[0])

    return () => window.clearTimeout(timer)
}


// Окно остаётся открытым и показывает меню песни, на которую перешёл плеер.
function switchToTrack(id: string, frames = 0): void {
    if (!active || !uiState.overlay) return

    const track = getCurrentTrack()

    // Данные новой песни приходят не мгновенно: ждём несколько кадров, но не дольше полсекунды.
    if (!track || track.id !== id || !track.title) {
        if (frames < 30) window.requestAnimationFrame(() => switchToTrack(id, frames + 1))
        else uiState.navigation.closeEditor()

        return
    }

    // Позицию старого трека на новый возвращать нельзя.
    uiState.currentTrack = track
    uiState.playbackControlActive = false
    uiState.previewPlaying = false
    uiState.currentMode = 'text'

    updateHeaderTrack(track)

    void uiState.navigation.showLyricsMenu()
}

// Включает песню из «Мои тексты». Когда плеер перейдёт на неё, окно покажет меню этой песни.
export function playTrackFromLibrary(trackId: string): boolean {
    dlog(`[HokenSync] Включаю песню из «Мои тексты»: ${trackId}, в окне сейчас: ${guardedTrackId || '—'}`)

    // Если плеер отклонил команду, говорим об этом: раньше ошибка была видна только в журнале.
    const fail = (error: unknown): void => {
        if (pendingTrackId === trackId) pendingTrackId = ''

        showToast('Не удалось включить', 'error', t('Плеер не принял команду: {reason}', { reason: error instanceof Error ? error.message : String(error) }))
    }

    // Эта песня уже играет: перематываем на начало и показываем её меню.
    if (trackId === guardedTrackId) {
        const ok = playTrackById(trackId, undefined, fail)

        if (ok) void uiState.navigation.showLyricsMenu()

        return ok
    }

    pendingTrackId = trackId

    if (!playTrackById(trackId, undefined, fail)) {
        pendingTrackId = ''
        return false
    }

    return true
}