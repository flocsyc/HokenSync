// «Поток исполнителей»: слушаем песни только выбранных исполнителей (от двух), по очереди или вперемешку.
//
// Как это работает. Список песен исполнителя берём через resources.read (artists.getArtistTrackIds). Порядок строит
// createStreamPlan. Первая песня включается через playTrackById, остальные ставятся в очередь Яндекс Музыки
// (addTrackToQueueById, в конец): сразу большой запас (QUEUE_TARGET песен), он пополняется при смене песни. Состояние
// потока запоминается, и после перезапуска приложения поток продолжается.
// Если после запуска в очереди уже есть чужие песни, которые мы убрать не можем, поток переходит на «ручной» режим:
// за 1,5 с до конца песни следующая включается через playTrackById.
import { dlog, dwarn } from './log'
import {
    addTrackToQueueById,
    getCurrentTrack,
    getProgressSeconds,
    getRepeatMode,
    onHostTrackChange,
    playTrackById,
    readQueueSnapshot,
    readResource,
    setRepeatMode,
} from './pulsesync'
import { createPlaylistOrder, createStreamPlan, extractArtists, parseTrackIds, type ArtistTrackList, type StreamArtist, type StreamMode, type StreamPlan } from './artist-stream-plan'
import { addTracksToPlaylistByApi } from './playlist-api'
import { showToast } from './ui/toast'
import { t } from './i18n'

export type { StreamArtist, StreamMode } from './artist-stream-plan'

const STORAGE_KEY = 'hokensync.artistStream.v1'
const MAX_ARTISTS = 12
// Сколько песен держим в очереди после текущей и когда пополняем: по одной, как только из очереди убрали песню.
const QUEUE_TARGET = 30
const QUEUE_REFILL_MIN = 1
const QUEUE_GAP_MS = 120
// Данные песен запрашиваем порциями.
const META_CHUNK = 40
const ACTIVE_KEY = 'hokensync.artistStream.active.v1'
const ACTIVE_ISSUED_LIMIT = 1000
const MANUAL_SWITCH_SECONDS = 1.5
const MANUAL_TICK_MS = 500
const SETTLE_MS = 1500

export interface StreamState {
    artists: StreamArtist[]
    mode: StreamMode
    // idle — не запущен, loading — собирает песни, active — идёт.
    status: 'idle' | 'loading' | 'active'
    manual: boolean
    // Идёт добавление песен в плейлист: сколько добавлено из скольких.
    playlistBusy: boolean
    playlistDone: number
    playlistTotal: number
}

interface PlannedTrack {
    id: string
    albumId?: string
}

const state: StreamState = { artists: [], mode: 'alternate', status: 'idle', manual: false, playlistBusy: false, playlistDone: 0, playlistTotal: 0 }
const listeners = new Set<() => void>()

let plan: StreamPlan | null = null
let issued = new Set<string>()
let upcoming: PlannedTrack[] = []
let unsubscribeTrack: (() => void) | null = null
let manualTimer: ReturnType<typeof setInterval> | null = null
let manualSwitchedFor = ''
let topUpRunning = false
let runId = 0
// Сразу после запуска плеер может сообщить о смене песни со старой песни: в это окно чужие песни не считаются «другой песней».
let ignoreForeignUntil = 0

function notify(): void {
    for (const listener of [...listeners]) listener()
}

export function getStreamState(): Readonly<StreamState> {
    return state
}

export function onStreamChange(listener: () => void): () => void {
    listeners.add(listener)

    return () => listeners.delete(listener)
}

// --- Выбор исполнителей (запоминается) ---

function save(): void {
    try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify({ artists: state.artists, mode: state.mode }))
    } catch {
        // Не сохранилось: выбор останется до перезапуска.
    }
}

function load(): void {
    try {
        const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null') as { artists?: unknown; mode?: unknown } | null

        if (!raw) return

        if (Array.isArray(raw.artists)) {
            state.artists = raw.artists
                .filter((item): item is StreamArtist => Boolean(item) && typeof (item as StreamArtist).id === 'string' && typeof (item as StreamArtist).name === 'string')
                .slice(0, MAX_ARTISTS)
        }

        if (raw.mode === 'alternate' || raw.mode === 'mix') state.mode = raw.mode
    } catch {
        // Повреждённые данные: начинаем с пустого выбора.
    }
}

load()

// Состояние идущего потока: чтобы после перезапуска приложения он продолжился (очередь Яндекс Музыка восстанавливает сама).
function saveActive(): void {
    if (state.status !== 'active') return

    try {
        localStorage.setItem(
            ACTIVE_KEY,
            JSON.stringify({ artists: state.artists, mode: state.mode, issued: Array.from(issued).slice(-ACTIVE_ISSUED_LIMIT) }),
        )
    } catch {
        // Не сохранилось: после перезапуска поток придётся запустить заново.
    }
}

function clearActive(): void {
    try {
        localStorage.removeItem(ACTIVE_KEY)
    } catch {
        // Нечего очищать.
    }
}

export function addStreamArtist(artist: StreamArtist): boolean {
    if (state.status !== 'idle' || state.artists.some((item) => item.id === artist.id) || state.artists.length >= MAX_ARTISTS) return false

    state.artists = [...state.artists, artist]
    save()
    notify()

    return true
}

export function removeStreamArtist(id: string): void {
    if (state.status !== 'idle') return

    state.artists = state.artists.filter((item) => item.id !== id)
    save()
    notify()
}

export function setStreamMode(mode: StreamMode): void {
    if (state.status !== 'idle') return

    state.mode = mode
    save()
    notify()
}

// --- Поиск исполнителя по имени ---

// Параметры поиска Яндекс Музыки в документации SDK не описаны: сервер на запрос с одним text отвечает 400. Пробуем
// несколько вариантов и запоминаем тот, что сработал (результат разбирается устойчиво, см. extractArtists).
const SEARCH_VARIANTS: Array<(text: string) => Record<string, unknown>> = [
    (text) => ({ text, type: 'artist' }),
    (text) => ({ text, type: 'all' }),
    (text) => ({ text, type: 'artist', page: 0 }),
    (text) => ({ text, type: 'all', page: 0 }),
]
let workingSearch = -1

// --- Аватарки исполнителей ---
// Запоминаем адреса из любых ответов поиска. Исполнителям из подсказок (песня, страница, очередь) аватарки часто не приходят:
// для них loadArtistImages ищет исполнителя по имени и берёт картинку из ответа поиска по совпавшему id.
const imageCache = new Map<string, string>()
const imageTried = new Set<string>()
// Поиск по имени ничего не принёс несколько раз подряд и ни одной картинки так и не появилось: формат ответа без картинок, не мучаем сервер.
const IMAGE_GIVE_UP_AFTER = 3
const IMAGE_PARALLEL = 3
let imageMisses = 0

export function rememberArtistImages(artists: readonly StreamArtist[]): void {
    for (const artist of artists) if (artist.image) imageCache.set(artist.id, artist.image)
}

export function cachedArtistImage(id: string): string | undefined {
    return imageCache.get(id)
}

// Догружает аватарки тем, у кого их нет; onUpdate вызывается после каждой найденной, чтобы форма обновила кружки.
export async function loadArtistImages(artists: readonly StreamArtist[], onUpdate: () => void): Promise<void> {
    rememberArtistImages(artists)

    const queue = artists.filter((artist) => !imageCache.has(artist.id) && !imageTried.has(artist.id))
    let found = 0

    const worker = async (): Promise<void> => {
        for (let artist = queue.shift(); artist; artist = queue.shift()) {
            if (imageMisses >= IMAGE_GIVE_UP_AFTER && imageCache.size === 0) return

            imageTried.add(artist.id)

            try {
                await searchArtists(artist.name)
            } catch {
                continue
            }

            if (imageCache.has(artist.id)) {
                imageMisses = 0
                found += 1
                onUpdate()
            } else {
                imageMisses += 1
            }
        }
    }

    await Promise.all(Array.from({ length: IMAGE_PARALLEL }, () => worker()))

    if (found) dlog(`[HokenSync ПОТОК] аватарок найдено: ${found}`)
}

export async function searchArtists(text: string): Promise<StreamArtist[]> {
    const query = text.trim()

    if (!query) return []

    const order = workingSearch >= 0 ? [workingSearch] : SEARCH_VARIANTS.map((_, index) => index)
    let lastError: unknown = null

    for (const index of order) {
        try {
            const response = await readResource('search', 'getInstantMixedSearch', SEARCH_VARIANTS[index]!(query))

            workingSearch = index

            const artists = extractArtists(response)

            rememberArtistImages(artists)

            return artists
        } catch (error) {
            lastError = error
        }
    }

    workingSearch = -1
    throw lastError instanceof Error ? lastError : new Error('поиск не ответил')
}

// --- Запуск и остановка потока ---

async function loadTrackLists(artists: readonly StreamArtist[]): Promise<ArtistTrackList[]> {
    const lists: ArtistTrackList[] = []

    for (const artist of artists) {
        const ids = parseTrackIds(await readResource('artists', 'getArtistTrackIds', { artistId: artist.id }))

        if (!ids.length) throw new Error(t('У исполнителя {name} не нашлось песен', { name: artist.name }))

        lists.push({ artistId: artist.id, ids })
    }

    return lists
}

interface TrackMetaLike {
    id?: unknown
    available?: unknown
    albums?: Array<{ id?: unknown }>
}

// Берёт из плана count доступных песен вместе с id альбома (нужен для постановки в очередь). Недоступные пропускаются.
async function pull(count: number): Promise<PlannedTrack[]> {
    const result: PlannedTrack[] = []

    for (let round = 0; round < 4 && result.length < count && plan; round += 1) {
        const ids: string[] = []

        // Ровно столько, сколько не хватает: лишние песни, взятые из плана, нарушили бы чередование исполнителей.
        for (let index = 0; index < count - result.length; index += 1) {
            const id = plan.next()

            if (id) ids.push(id)
        }

        if (!ids.length) break

        const metas: TrackMetaLike[] = []

        for (let from = 0; from < ids.length; from += META_CHUNK) {
            try {
                const chunk = (await readResource('tracks', 'getTracksMeta', { trackIds: ids.slice(from, from + META_CHUNK) })) as TrackMetaLike[]

                if (Array.isArray(chunk)) metas.push(...chunk)
            } catch (error) {
                dlog('[HokenSync ПОТОК] Не удалось получить данные песен:', error)
            }
        }

        const byId = new Map<string, TrackMetaLike>()

        for (const meta of metas) if (meta && meta.id != null) byId.set(String(meta.id), meta)

        for (const id of ids) {
            const meta = byId.get(id)

            // Данных нет — всё равно пробуем (id верный); данные есть и песня недоступна — пропускаем.
            if (meta && meta.available === false) continue

            if (result.length < count) {
                const albumId = meta?.albums?.[0]?.id

                result.push({ id, albumId: albumId != null ? String(albumId) : undefined })
            }
        }
    }

    return result
}

// Данные песен (доступность и альбом); недоступные пропускаются. Нет данных — песня остаётся (id верный).
async function resolveTracks(ids: readonly string[]): Promise<PlannedTrack[]> {
    const byId = new Map<string, TrackMetaLike>()

    for (let from = 0; from < ids.length; from += META_CHUNK) {
        try {
            const chunk = (await readResource('tracks', 'getTracksMeta', { trackIds: ids.slice(from, from + META_CHUNK) })) as TrackMetaLike[]

            if (Array.isArray(chunk)) for (const meta of chunk) if (meta && meta.id != null) byId.set(String(meta.id), meta)
        } catch (error) {
            dlog('[HokenSync ПЛЕЙЛИСТ] Не удалось получить данные песен:', error)
        }
    }

    const result: PlannedTrack[] = []

    for (const id of ids) {
        const meta = byId.get(id)

        if (meta && meta.available === false) continue

        const albumId = meta?.albums?.[0]?.id

        result.push({ id, albumId: albumId != null ? String(albumId) : undefined })
    }

    return result
}

// Выбор плейлиста: номер готового плейлиста Яндекс Музыки (null — новый с названием из поля), запоминается.
const PLAYLIST_KIND_KEY = 'hokensync.artistStream.playlistKind.v1'
const PLAYLIST_NAME_KEY = 'hokensync.artistStream.playlistName.v1'
let playlistStop = false

function readStored(key: string): string {
    try {
        return localStorage.getItem(key) ?? ''
    } catch {
        return ''
    }
}

function writeStored(key: string, value: string): void {
    try {
        if (value) localStorage.setItem(key, value)
        else localStorage.removeItem(key)
    } catch {
        // Не сохранилось: выбор останется до закрытия панели.
    }
}

export function getPlaylistKind(): number | null {
    const kind = Number(readStored(PLAYLIST_KIND_KEY))

    return Number.isInteger(kind) && kind > 0 ? kind : null
}

export function setPlaylistKind(kind: number | null): void {
    writeStored(PLAYLIST_KIND_KEY, kind === null ? '' : String(kind))
}

export function getPlaylistName(): string {
    return readStored(PLAYLIST_NAME_KEY)
}

export function setPlaylistName(name: string): void {
    writeStored(PLAYLIST_NAME_KEY, name)
}

export function stopPlaylist(): void {
    playlistStop = true
}

// Добавляет все песни выбранных исполнителей (порядок как в выбранном режиме) в выбранный плейлист или в новый с названием из поля.
// Работает, пока поток не запущен.
export async function createArtistsPlaylist(): Promise<void> {
    const kind = getPlaylistKind()
    const name = getPlaylistName().trim()

    if (state.status !== 'idle' || state.playlistBusy || !state.artists.length) return

    if (kind === null && !name) {
        showToast('Песни не добавлены', 'warning', t('Выбери плейлист или впиши название нового.'))
        return
    }

    state.playlistBusy = true
    state.playlistDone = 0
    state.playlistTotal = 0
    playlistStop = false
    notify()

    try {
        const lists = await loadTrackLists(state.artists)
        const tracks = await resolveTracks(createPlaylistOrder(lists, state.mode))

        if (!tracks.length) throw new Error(t('Не нашлось доступных песен'))

        state.playlistTotal = tracks.length
        notify()

        const result = await addTracksToPlaylistByApi(
            kind === null ? { title: name } : { kind },
            tracks,
            (done) => {
                state.playlistDone = done
                notify()
            },
            () => playlistStop,
        )

        // Новый плейлист дальше выбирается как готовый, а не создаётся заново при следующем нажатии
        if (result.created) {
            setPlaylistKind(result.kind)
            setPlaylistName('')
        }

        dlog(`[HokenSync ПЛЕЙЛИСТ] «${result.title}»: добавлено ${result.added}, уже были ${result.skipped}, плейлист ${result.created ? 'создан' : 'выбран'}`)
        showToast(
            playlistStop ? 'Добавление остановлено' : 'Песни добавлены',
            'success',
            result.skipped
                ? t('{name}: добавлено {count}, уже были {skipped}', { name: result.title, count: result.added, skipped: result.skipped })
                : t('{name}: песен {count}', { name: result.title, count: result.added }),
        )
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error)

        dwarn('[HokenSync ПЛЕЙЛИСТ] Не удалось добавить песни:', error)
        showToast('Песни не добавлены', 'error', message)
    } finally {
        state.playlistBusy = false
        notify()
    }
}

function clearTimers(): void {
    if (manualTimer !== null) clearInterval(manualTimer)

    manualTimer = null
    unsubscribeTrack?.()
    unsubscribeTrack = null
}

export function stopStream(reason?: string): void {
    const was = state.status

    runId += 1
    clearTimers()
    clearActive()
    plan = null
    upcoming = []
    issued = new Set()
    manualSwitchedFor = ''
    state.status = 'idle'
    state.manual = false
    notify()

    if (was !== 'idle') {
        dlog(`[HokenSync ПОТОК] остановлен${reason ? `: ${reason}` : ''}`)

        if (reason) showToast('Поток остановлен', 'info', reason)
    }
}

async function queueAfterCurrent(): Promise<{ ids: string[]; current: string | null }> {
    const snapshot = (await readQueueSnapshot()) as { currentIndex?: number | null; items?: Array<{ id?: unknown }> } | null
    const items = snapshot?.items ?? []
    const index = typeof snapshot?.currentIndex === 'number' ? snapshot.currentIndex : -1

    return {
        ids: items.slice(index + 1).map((item) => String(item.id)),
        current: index >= 0 && items[index] ? String(items[index]!.id) : null,
    }
}

// Пополняет очередь, чтобы после текущей песни было QUEUE_TARGET песен потока.
async function topUp(id: number): Promise<void> {
    if (topUpRunning || state.manual) return

    topUpRunning = true

    try {
        const { ids } = await queueAfterCurrent()
        const missing = QUEUE_TARGET - ids.length

        if (missing < QUEUE_REFILL_MIN || id !== runId) return

        const tracks = await pull(missing)

        for (const track of tracks) {
            if (id !== runId) return

            issued.add(track.id)
            addTrackToQueueById(track.id, { albumId: track.albumId, position: 'last' })
            await new Promise((resolve) => setTimeout(resolve, QUEUE_GAP_MS))
        }

        saveActive()
        dlog(`[HokenSync ПОТОК] в очередь добавлено песен: ${tracks.length}`)
    } catch (error) {
        dwarn('[HokenSync ПОТОК] Не удалось пополнить очередь:', error)
    } finally {
        topUpRunning = false
    }
}

async function prepareNext(): Promise<void> {
    if (upcoming.length) return

    upcoming = await pull(1)
}

function playUpcoming(): void {
    const next = upcoming.shift()

    if (!next) return

    issued.add(next.id)
    manualSwitchedFor = getCurrentTrack()?.id ?? ''
    playTrackById(next.id, { albumId: next.albumId })
    void prepareNext()
}

function startManualMode(): void {
    state.manual = true
    dlog('[HokenSync ПОТОК] в очереди уже есть чужие песни: работаю в ручном режиме (следующая включается за 1,5 с до конца)')
    notify()
    void prepareNext()

    manualTimer = setInterval(() => {
        const track = getCurrentTrack()
        const position = getProgressSeconds(MANUAL_TICK_MS)

        if (!track || position === null || typeof track.duration !== 'number' || state.status !== 'active') return
        if (manualSwitchedFor === track.id) return

        if (track.duration - position <= MANUAL_SWITCH_SECONDS && upcoming.length) playUpcoming()
    }, MANUAL_TICK_MS)
}

function onTrackChanged(trackId: string | null): void {
    if (state.status !== 'active' || !trackId) return

    // Включили песню не из потока (сами или Яндекс переключился на свою): поток уступает.
    if (!issued.has(trackId)) {
        if (Date.now() < ignoreForeignUntil) return

        if (state.manual) {
            // В ручном режиме Яндекс мог перейти на чужую песню из очереди раньше нас: берём управление обратно.
            if (upcoming.length) {
                playUpcoming()
                return
            }
        }

        stopStream(t('Включена другая песня, поток выключен.'))
        return
    }

    manualSwitchedFor = ''
    saveActive()

    if (!state.manual) void topUp(runId)
}

export async function startStream(): Promise<void> {
    if (state.status !== 'idle') return

    if (state.artists.length < 2) {
        showToast('Выбери двух исполнителей', 'warning', t('Для потока нужно минимум два исполнителя.'))
        return
    }

    const id = (runId += 1)

    state.status = 'loading'
    notify()

    try {
        const lists = await loadTrackLists(state.artists)

        if (id !== runId) return

        plan = createStreamPlan(lists, state.mode)
        issued = new Set()
        upcoming = []

        const first = (await pull(1))[0]

        if (!first || id !== runId) throw new Error(t('Не нашлось доступных песен'))

        // Повтор одной песни остановил бы поток на первой песне.
        if (getRepeatMode() === 'one') setRepeatMode('none')

        issued.add(first.id)
        ignoreForeignUntil = Date.now() + SETTLE_MS + 1500
        state.status = 'active'
        notify()
        unsubscribeTrack = onHostTrackChange((track) => onTrackChanged(track?.id ?? null))
        playTrackById(first.id, { albumId: first.albumId })
        saveActive()
        dlog(`[HokenSync ПОТОК] запущен: исполнителей ${state.artists.length}, режим ${state.mode}, первая песня ${first.id}`)

        // Даём очереди обновиться и смотрим, что в ней после текущей песни.
        await new Promise((resolve) => setTimeout(resolve, SETTLE_MS))

        if (id !== runId) return

        const { ids } = await queueAfterCurrent()
        const foreign = ids.filter((trackId) => !issued.has(trackId))

        if (foreign.length) startManualMode()
        else await topUp(id)
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error)

        if (id === runId) {
            stopStream()
            showToast('Поток не запущен', 'error', message)
        }
    }
}

// После перезапуска приложения: если поток был включён и сейчас играет песня из него, продолжаем. Очередь уже восстановлена
// Яндекс Музыкой, поэтому достаточно собрать заново список песен и дальше пополнять очередь.
async function resumeStream(saved: { artists: StreamArtist[]; mode: StreamMode; issued: string[] }): Promise<void> {
    const id = (runId += 1)

    state.artists = saved.artists
    state.mode = saved.mode
    state.status = 'loading'
    notify()

    try {
        const lists = await loadTrackLists(state.artists)

        if (id !== runId) return

        issued = new Set(saved.issued)
        plan = createStreamPlan(lists, state.mode, Math.random, issued)
        upcoming = []
        ignoreForeignUntil = Date.now() + 3000
        state.status = 'active'
        notify()
        unsubscribeTrack = onHostTrackChange((track) => onTrackChanged(track?.id ?? null))
        dlog(`[HokenSync ПОТОК] продолжен после перезапуска: исполнителей ${state.artists.length}, режим ${state.mode}`)

        const { ids } = await queueAfterCurrent()

        if (ids.some((trackId) => !issued.has(trackId))) startManualMode()
        else await topUp(id)
    } catch (error) {
        dwarn('[HokenSync ПОТОК] Не удалось продолжить поток:', error)

        if (id === runId) stopStream()
    }
}

// Запускается вместе с аддоном: ждёт, пока плеер сообщит текущую песню, и продолжает сохранённый поток.
export function startStreamResume(): () => void {
    let raw: { artists?: unknown; mode?: unknown; issued?: unknown } | null = null

    try {
        raw = JSON.parse(localStorage.getItem(ACTIVE_KEY) ?? 'null')
    } catch {
        raw = null
    }

    if (!raw || !Array.isArray(raw.artists) || !Array.isArray(raw.issued) || (raw.mode !== 'alternate' && raw.mode !== 'mix')) return () => {}

    const saved = {
        artists: (raw.artists as StreamArtist[]).filter((item) => item && typeof item.id === 'string' && typeof item.name === 'string'),
        mode: raw.mode as StreamMode,
        issued: (raw.issued as unknown[]).filter((item): item is string => typeof item === 'string'),
    }

    let tries = 0
    let timer: ReturnType<typeof setTimeout> | null = null

    const poll = (): void => {
        timer = null

        const current = getCurrentTrack()

        if (current) {
            // Играет песня не из потока (пока приложение было закрыто, включили другую): продолжать нечего.
            if (saved.issued.includes(current.id) && saved.artists.length >= 2) void resumeStream(saved)
            else clearActive()

            return
        }

        if (++tries < 20) timer = setTimeout(poll, 2000)
    }

    timer = setTimeout(poll, 3000)

    return () => {
        if (timer !== null) clearTimeout(timer)
    }
}
