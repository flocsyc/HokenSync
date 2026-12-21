// «Остановить после этого трека»: текущая песня доигрывается, в конце громкость плавно уходит в ноль, затем плеер ставится
// на паузу, а громкость возвращается сразу, как только пауза подтверждена (около 2 секунд). Для стримеров: в Яндекс Музыке такой функции нет.
//
// Громкость в SDK — положение ползунка 0–1 (уже «по слуху»), поэтому затухание линейное по ползунку.
//
// Яндекс Музыка плавно переходит к следующей песне: у каждой песни в данных есть fade.outStart — момент, с которого
// плеер начинает переход, и ровно с этого момента он считает текущей уже следующую песню (старая ещё звучит, гаснет). Паузой
// это не остановить без «чужого» начала, поэтому, если данные о переходе есть, затухание и пауза приходятся на момент ДО его
// начала: песня заканчивается плавно за несколько секунд до конца (это та часть, где её и так гасит Яндекс). Если переход
// в Яндекс Музыке выключен, в настройках можно включить «доигрывать до конца»: тогда данные о переходе не учитываются.
import { getHokenSettings } from './hoken-settings'
import { getCurrentTrack, getProgressSeconds, getRepeatMode, getVolume, isPlaying, pause, readResource, setRepeatMode, setVolume } from './pulsesync'
import { dlog, dwarn } from './log'

// Затухание длится FADE_SECONDS секунд и заканчивается моментом паузы; пауза ставится за END_MARGIN_SECONDS до конца песни
// или, если известно начало перехода (fade.outStart), за CROSSFADE_LEAD_SECONDS до него.
export const FADE_SECONDS = 2
export const END_MARGIN_SECONDS = 0.8
// Пауза ставится раньше начала перехода. По собственным строкам плеера Яндекса «[CrossMediaPlayer]» (песня с fade.outStart = 236):
// earlyOutStart = 235 (на секунду раньше outStart), swapTime = 235,3, в этот момент он переключается на следующую песню
// («Автопереключение на следующий трек», currentTime = 235,33). Значит, паузу нужно поставить раньше outStart − 1 + 0,3:
// минус секунда (earlyOutStart) и ещё полсекунды на шаг проверки (0,25 с), дорогу команды до плеера и запас.
export const CROSSFADE_LEAD_SECONDS = 1.5
const TICK_MS = 250
// Далеко от конца песни проверяем редко (каждые 1,5 с) и позицию спрашиваем у PulseSync раз в секунду, рядом с концом — часто.
const FAR_TICK_MS = 1500
const FAR_REMAINING_SECONDS = 10
const FAR_REFRESH_MS = 1000
const NEAR_REFRESH_MS = 250
// После паузы убеждаемся, что плеер действительно встал: проверяем каждые CONFIRM_MS, повторяем паузу, если музыка снова пошла.
const CONFIRM_MS = 250
const CONFIRM_CALM_TICKS = 8
const CONFIRM_TIMEOUT_MS = 6000
const RESTORE_KEY = 'hokensync-volume-restore'
// Прошлая версия (1.0.38) на время остановки меняла запись crossFadeMode в localStorage Яндекса. Теперь так не делаем,
// но если приложение закрыли в тот момент, при запуске возвращаем запись как была.
const CROSSFADE_KEY = 'crossFadeMode'
const CROSSFADE_BACKUP_KEY = 'hokensync-crossfade-restore'

function isValidOutStart(outStart: number | null, duration: number): outStart is number {
    return outStart !== null && outStart > 0 && outStart < duration
}

// За сколько секунд до конца песни ставится пауза. outStart — fade.outStart из данных трека (секунды от начала) или null.
export function pauseMargin(duration: number, outStart: number | null): number {
    if (!isValidOutStart(outStart, duration)) return END_MARGIN_SECONDS

    // Не меньше обычного запаса и не больше трети песни (данные о переходе могут оказаться странными).
    return Math.min(Math.max(END_MARGIN_SECONDS, duration - outStart + CROSSFADE_LEAD_SECONDS), duration / 3)
}

// Сколько секунд до конца песни идёт затухание (вместе с тишиной до паузы).
export function fadeSpan(duration: number, outStart: number | null): number {
    const margin = pauseMargin(duration, outStart)

    return Math.max(margin + 1, Math.min(margin + FADE_SECONDS, duration * 0.5))
}

// Во сколько раз уменьшить громкость, когда до конца песни осталось remaining секунд: 1 — без изменений, 0 — тишина.
export function fadeFactor(remaining: number, span: number, margin = END_MARGIN_SECONDS): number {
    if (remaining >= span) return 1
    if (remaining <= margin) return 0

    return (remaining - margin) / (span - margin)
}

type Listener = (armed: boolean) => void

let armed = false
let timer: ReturnType<typeof setTimeout> | null = null
let confirmTimer: ReturnType<typeof setInterval> | null = null
let originalVolume: number | null = null
let originalRepeat: string | null = null
let fadeTrackId = ''
// Длина затухания, с которой оно началось (если включили поздно, оно короче обычного).
let activeSpan = 0
let lastRemaining = Number.POSITIVE_INFINITY
let lastPosition = 0
// fade.outStart текущей песни (из getTracksMeta): когда Яндекс сам начинает переход к следующей.
let metaTrackId = ''
let outStart: number | null = null
let metaRequestedFor = ''
// Песня, для которой включена остановка. Если Яндекс перешёл на другую у самого конца, остановка не успела: ставим паузу сразу.
let armedTrackId = ''
// Режим «на следующей песне»: сколько секунд до конца считается, что смена трека — это переход к следующей (а не ручное переключение).
let switchWindow = 8
let nextModeLogged = false
const listeners = new Set<Listener>()

function notify(): void {
    for (const listener of [...listeners]) listener(armed)
}

export function isStopArmed(): boolean {
    return armed
}

export function onStopChange(listener: Listener): () => void {
    listeners.add(listener)

    return () => listeners.delete(listener)
}

// Громкость и режим повтора помним на диске: если приложение закроют посреди затухания, при запуске вернём их.
function rememberState(volume: number | null, repeat: string | null): void {
    try {
        if (volume === null) localStorage.removeItem(RESTORE_KEY)
        else localStorage.setItem(RESTORE_KEY, JSON.stringify({ volume, repeat }))
    } catch {
        // Хранилище недоступно: всё вернётся только при обычной работе.
    }
}

function restoreCrossfade(): void {
    try {
        const backup = localStorage.getItem(CROSSFADE_BACKUP_KEY)

        if (backup) {
            localStorage.setItem(CROSSFADE_KEY, backup)
            localStorage.removeItem(CROSSFADE_BACKUP_KEY)
            dlog('[HokenSync] Плавный переход Яндекса возвращён (запись crossFadeMode осталась от прошлой версии)')
        }
    } catch {
        // Нечего возвращать.
    }
}

function restoreVolume(): void {
    if (originalVolume !== null) setVolume(originalVolume)
    if (originalRepeat !== null && getRepeatMode() !== originalRepeat) setRepeatMode(originalRepeat)

    originalVolume = null
    originalRepeat = null
    fadeTrackId = ''
    lastRemaining = Number.POSITIVE_INFINITY
    rememberState(null, null)
}

// Песня доиграна: тишина, пауза, затем проверка, что плеер встал; только потом возвращаем громкость и повтор.
function finish(reason: string): void {
    // Остановка могла сработать, пока громкость ещё не трогали (трек сменился рано): запоминаем её, чтобы вернуть потом.
    if (originalVolume === null) {
        originalVolume = getVolume() ?? 1
        originalRepeat = null
        rememberState(originalVolume, null)
    }

    setVolume(0)
    pause()
    armed = false
    stopTimer()
    notify()
    dlog(`[HokenSync] Остановка после трека: пауза (${reason}), осталось ${lastRemaining.toFixed(2)} с`)

    stopConfirm()

    let calm = 0
    let elapsed = 0

    // Плеер мог не послушаться или после паузы всё равно перейти на следующую песню: пока музыка играет, повторяем паузу
    // при нулевой громкости. Когда плеер стоит несколько проверок подряд, ждём, пока воспроизведение продолжат.
    confirmTimer = setInterval(() => {
        elapsed += CONFIRM_MS

        // Раз в секунду в консоль: что видит аддон (нужно, если плеер поведёт себя неожиданно).
        if (elapsed % 1000 === 0 && elapsed <= 4000) {
            dlog(`[HokenSync] Остановка после трека: проверка ${elapsed / 1000} с, играет=${isPlaying()}, песня=${getCurrentTrack()?.id ?? '—'}`)
        }

        if (isPlaying()) {
            calm = 0
            setVolume(0)
            pause()
            dlog('[HokenSync] Остановка после трека: плеер ещё играет, пауза повторена')
        } else {
            calm += 1
        }

        if (calm >= CONFIRM_CALM_TICKS) {
            // Плеер стоит уже CONFIRM_CALM_TICKS проверок подряд: возвращаем громкость и повтор сразу, не дожидаясь продолжения.
            stopConfirm()
            restoreVolume()
            dlog('[HokenSync] Остановка после трека: пауза подтверждена, громкость и повтор возвращены')
        } else if (elapsed >= CONFIRM_TIMEOUT_MS) {
            stopConfirm()
            restoreVolume()
        }
    }, CONFIRM_MS)
}

function stopConfirm(): void {
    if (confirmTimer !== null) clearInterval(confirmTimer)

    confirmTimer = null
}

// Спрашиваем у Яндекса данные трека (раз на песню): нужен fade.outStart.
function loadFadeInfo(trackId: string): void {
    if (metaRequestedFor === trackId) return

    metaRequestedFor = trackId
    void readResource('tracks', 'getTracksMeta', { trackIds: [trackId] })
        .then((response) => {
            const meta = (Array.isArray(response) ? response[0] : null) as { fade?: { outStart?: unknown } } | null
            const value = meta?.fade?.outStart

            metaTrackId = trackId
            outStart = typeof value === 'number' && Number.isFinite(value) ? value : null
            dlog(`[HokenSync] Остановка после трека: у песни ${trackId} fade.outStart = ${outStart ?? 'нет'}`)
        })
        .catch((error) => {
            metaTrackId = trackId
            outStart = null
            dwarn('[HokenSync] Остановка после трека: данные песни не получены:', error)
        })
}

// Один шаг проверки. Возвращает, через сколько миллисекунд проверить снова: далеко от конца песни — редко, рядом — часто.
function tick(): number {
    const track = getCurrentTrack()
    const position = getProgressSeconds(lastRemaining > FADE_SECONDS + END_MARGIN_SECONDS + 8 ? FAR_REFRESH_MS : NEAR_REFRESH_MS)
    const duration = track?.duration

    if (!track || position === null || typeof duration !== 'number' || !(duration > 0)) return FAR_TICK_MS

    loadFadeInfo(track.id)

    // Трек сменился. Рядом с концом песни это значит, что Яндекс уже перешёл на следующую (остановка не успела): ставим следующую
    // на паузу сразу. Далеко от конца песню переключили вручную: остановка относится к новой песне.
    if (armedTrackId && track.id !== armedTrackId) {
        armedTrackId = track.id

        if (lastRemaining <= Math.max(activeSpan + 1, switchWindow)) {
            finish('трек сменился')

            return TICK_MS
        }

        // Песню переключили далеко от конца: остановка относилась к прежней песне, на новую не переносится.
        dlog('[HokenSync] Остановка после трека: песню переключили, остановка выключена')
        cancelStopAfterTrack()

        return TICK_MS
    }

    armedTrackId = track.id

    // Позиция резко ушла назад в конце песни: плеер начал её заново (повтор), значит, конец пройден.
    if (originalVolume !== null && lastPosition - position > 5) {
        finish('песня началась заново')

        return TICK_MS
    }

    lastPosition = position

    // Пауза во время затухания: возвращаем громкость, затухание начнётся заново после продолжения.
    if (!isPlaying()) {
        if (originalVolume !== null) restoreVolume()

        return FAR_TICK_MS
    }

    const remaining = duration - position
    // Если переход в Яндекс Музыке выключен, в настройках включают «доигрывать до конца»: тогда данные о переходе не нужны.
    const knownOutStart = metaTrackId === track.id && !getHokenSettings().stopFullSong ? outStart : null
    const margin = pauseMargin(duration, knownOutStart)
    const span = fadeSpan(duration, knownOutStart)

    lastRemaining = remaining

    // Режим «на следующей песне»: громкость не трогаем, ждём, пока Яндекс перейдёт к следующей песне (он делает это в начале
    // своего плавного перехода или в конце песни), и в этот момент сразу ставим паузу. Следующая песня не успевает зазвучать.
    if (getHokenSettings().stopMode === 'next') {
        if (!nextModeLogged) {
            nextModeLogged = true
            dlog('[HokenSync] Остановка после трека: режим «На следующей песне», громкость не трогаю, жду перехода к следующей песне')
        }

        const crossfadeSeconds = metaTrackId === track.id && isValidOutStart(outStart, duration) ? duration - outStart : 0

        switchWindow = Math.max(8, crossfadeSeconds + 3)

        return remaining > FAR_REMAINING_SECONDS + switchWindow ? FAR_TICK_MS : TICK_MS
    }

    // Затухание ещё не началось: ждём своего часа (до конца далеко).
    if (originalVolume === null && remaining > span + 0.3) {
        return remaining > FAR_REMAINING_SECONDS ? FAR_TICK_MS : TICK_MS
    }

    // Перемотали назад из затухания.
    if (originalVolume !== null && remaining > activeSpan + 0.8) {
        restoreVolume()

        return remaining > FAR_REMAINING_SECONDS ? FAR_TICK_MS : TICK_MS
    }

    if (originalVolume === null) {
        originalVolume = getVolume() ?? 1
        originalRepeat = null
        fadeTrackId = track.id
        // Включили поздно: затухание короче обычного, но не короче секунды сверх запаса на паузу.
        activeSpan = Math.max(Math.min(remaining, span), margin + 1)
        rememberState(originalVolume, null)
        dlog(
            `[HokenSync] Остановка после трека: затухание началось, осталось ${remaining.toFixed(2)} с, длится ${activeSpan.toFixed(2)} с, пауза за ${margin.toFixed(2)} с до конца (fade.outStart = ${knownOutStart ?? 'нет'})`,
        )
    }

    if (remaining <= margin) {
        finish('конец песни')

        return TICK_MS
    }

    setVolume(originalVolume * fadeFactor(remaining, activeSpan, margin))

    return TICK_MS
}

function stopTimer(): void {
    if (timer !== null) clearTimeout(timer)

    timer = null
}

function run(): void {
    timer = null

    if (!armed) return

    const delay = tick()

    // Во время tick остановка могла сработать (armed стал false) или быть отменена: тогда новую проверку не ставим.
    if (armed && timer === null) timer = setTimeout(run, delay)
}

export function armStopAfterTrack(): void {
    if (armed) return

    armed = true
    armedTrackId = ''
    nextModeLogged = false
    lastRemaining = Number.POSITIVE_INFINITY
    stopConfirm()
    restoreVolume()
    timer = setTimeout(run, TICK_MS)
    notify()
    dlog(
        `[HokenSync] Остановка после трека: включена (режим: ${getHokenSettings().stopMode === 'next' ? 'на следующей песне' : 'за несколько секунд до конца'}, доигрывать до конца: ${getHokenSettings().stopFullSong ? 'да' : 'нет'})`,
    )
}

export function cancelStopAfterTrack(): void {
    if (!armed) return

    armed = false
    stopTimer()
    stopConfirm()
    restoreVolume()
    notify()
    dlog('[HokenSync] Остановка после трека: отменена')
}

export function toggleStopAfterTrack(): boolean {
    if (armed) cancelStopAfterTrack()
    else armStopAfterTrack()

    return armed
}

// Запуск аддона: если громкость осталась сниженной (приложение закрыли посреди затухания), возвращаем её.
export function startStopAfterTrack(): () => void {
    try {
        const raw = localStorage.getItem(RESTORE_KEY)

        if (raw) {
            const saved = JSON.parse(raw) as { volume?: unknown; repeat?: unknown }

            if (typeof saved.volume === 'number' && saved.volume >= 0 && saved.volume <= 1) setVolume(saved.volume)
            if (typeof saved.repeat === 'string') setRepeatMode(saved.repeat)

            rememberState(null, null)
        }
    } catch {
        // Нечего восстанавливать.
    }

    // Приложение закрыли, пока переход был выключен нами: возвращаем.
    restoreCrossfade()

    const onPageHide = (): void => {
        if (originalVolume !== null) setVolume(originalVolume)
        if (originalRepeat !== null && getRepeatMode() === 'one') setRepeatMode(originalRepeat)
    }

    window.addEventListener('pagehide', onPageHide)

    return () => {
        window.removeEventListener('pagehide', onPageHide)
        stopConfirm()
        cancelStopAfterTrack()
        listeners.clear()
    }
}
