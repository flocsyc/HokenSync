import type { AddonApi } from '@pulsesync/addon-sdk'
import type {
    AddonSettingValue,
    AddonSettings,
    AddonSettingsStore,
    PulseSyncPlayerSnapshot,
    PulseSyncProgressState,
    PulseSyncTrackMeta,
} from '@pulsesync/yamusic-types'
import { dlog, dwarn, derror } from './log'
import { migrateSavedKeys } from './storage'

function unwrapSetting<T>(entry: AddonSettingValue<T> | unknown, fallback: T): T {
    if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
        const record = entry as AddonSettingValue<T>

        if (typeof record.value !== 'undefined') {
            return record.value
        }

        if (typeof record.default !== 'undefined') {
            return record.default
        }
    }

    return typeof entry !== 'undefined' ? (entry as T) : fallback
}

export interface CurrentTrack {
    id: string
    // Название вместе с пометкой («Кофе мой друг (Live At …)»): по нему ищем и храним тексты, чтобы концертная версия и оригинал
    // не делили один текст. Для показа название отдельно — baseTitle.
    title: string
    // Название как у Яндекса, без пометки.
    baseTitle?: string
    artist: string
    artistId?: string
    // Все авторы трека для показа (artist — только первый: по нему ищем и сохраняем тексты).
    artists?: Array<{ id?: string; name: string }>
    duration?: number
    coverUrl?: string
    albumName?: string
    albumId?: string
    // Пометка к названию («Live At …», «Remix», «Slowed»): Яндекс хранит её отдельно от названия. Уже входит в title.
    version?: string
    hasNativeSyncLyrics: boolean
    lyricsAvailable: boolean
}

// Название с пометкой в скобках; если пометка уже есть в самом названии, оставляем как есть.
export function composeTitle(title: string, version: string | undefined): string {
    const cleaned = version?.replace(/^[\s(\[]+|[\s)\]]+$/g, '').trim()

    if (!cleaned) return title

    const normalize = (value: string): string => value.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')

    return normalize(title).includes(normalize(cleaned)) ? title : `${title} (${cleaned})`
}

// ── Связь с PulseSync ────────────────────────────────────────────────────────────────────────
// Аддон запущен через SDK (defineAddon): API плеера там асинхронный, поэтому последнее состояние
// плеера держим в памяти и отдаём синхронно. Старый синхронный window.pulsesyncApi не используется.
let host: AddonApi | null = null
let snapshot: PulseSyncPlayerSnapshot | null = null
let progressCache: number | PulseSyncProgressState | undefined
let progressRefreshing = false
// Когда (performance.now) пришло последнее значение позиции: по нему страница текста ведёт время между событиями.
let progressAt = 0
// Когда последний раз просили у PulseSync свежую позицию: чаще раза в REFRESH_MS не просим, между запросами позицию досчитываем по времени.
let progressRequestedAt = Number.NEGATIVE_INFINITY
const PROGRESS_REFRESH_MS = 300
let stopSnapshotWatch: (() => void) | null = null
// Остальные части аддона подписываются на состояние плеера здесь, а у PulseSync подписка одна:
// он пишет в консоль каждый вызов подписки, и несколько подписок умножали бы этот спам.
const playerListeners = new Set<(snapshot: PulseSyncPlayerSnapshot) => void>()

function listMethods(target: unknown): string[] {
    const names = new Set<string>()

    try {
        let object = target as object | null

        while (object && object !== Object.prototype) {
            for (const name of Object.getOwnPropertyNames(object)) if (name !== 'constructor') names.add(name)

            object = Object.getPrototypeOf(object) as object | null
        }
    } catch {
        // Список нужен только для отладки.
    }

    return [...names].sort()
}

// Вызывается из start() аддона; null — аддон выключен.
export function bindHostApi(api: AddonApi | null): void {
    stopSnapshotWatch?.()
    stopSnapshotWatch = null
    playerListeners.clear()
    host = api
    snapshot = null
    progressCache = undefined
    progressAt = 0

    if (!api) return

    // Для отладки: какие методы SDK доступны (по ним видно, что можно добавить в аддон). Пишем напрямую в консоль:
    // в этот момент настройки ещё не прочитаны, и dlog (он зависит от режима отладки) молчал бы.
    // Строкой, а не объектом: консоль свернула бы объект в «Object», и его пришлось бы раскрывать вручную.
    dlog(
        '[HokenSync] Методы SDK: ' +
            JSON.stringify({
                client: listMethods(api.client),
                player: listMethods(api.player),
                resources: listMethods(api.resources),
                router: listMethods(api.router),
            }),
    )

    try {
        stopSnapshotWatch = api.player.onChange((next) => {
            const arrived = performance.now()
            // Снимок приходит и на смену громкости (затухание остановки после трека), и его позиция отстаёт на время доставки:
            // не откатываем досчитанную позицию на мелкую задержку (см. isStaleBehind).
            const stale = Boolean(next.isPlaying) && isStaleBehind(next.progress, arrived)

            snapshot = next

            if (!stale) {
                progressCache = next.progress ?? undefined
                progressAt = arrived
            }

            for (const listener of [...playerListeners]) {
                try {
                    listener(next)
                } catch (error) {
                    dwarn('[HokenSync] Ошибка в обработчике состояния плеера:', error)
                }
            }
        })

        void api.player
            .getSnapshot()
            .then((next) => {
                if (host !== api || snapshot) return

                snapshot = next
                progressCache = next.progress ?? undefined
                progressAt = performance.now()
            })
            .catch((error) => dwarn('[HokenSync] Не удалось прочитать состояние плеера:', error))
    } catch (error) {
        dwarn('[HokenSync] Не удалось подписаться на состояние плеера:', error)
    }
}

// onError — что показать пользователю, если PulseSync отклонил команду (иначе ошибка видна только в журнале).
function callHost(result: Promise<unknown>, action: string, onError?: (error: unknown) => void): void {
    result
        .then((value) => dlog(`[HokenSync] PulseSync выполнил ${action}:`, value))
        .catch((error) => {
            dwarn(`[HokenSync] PulseSync не выполнил ${action}:`, error)
            onError?.(error)
        })
}

function patchSnapshot(patch: Partial<Record<keyof PulseSyncPlayerSnapshot, unknown>>): void {
    if (snapshot) snapshot = { ...snapshot, ...patch } as PulseSyncPlayerSnapshot
}

// Есть ли у аддона доступ к плееру PulseSync (SDK подключён).
export function hasPulseSyncApi(): boolean {
    return Boolean(host)
}

// Сетевые запросы аддона (LRCLIB). Через SDK они идут через api.net и разрешены только адресам из allowedUrls
// (addon.config.mjs); обычный window.fetch в изолированном аддоне для внешних сайтов не рассчитан.
// Без SDK работает прежний fetch.
export function hostFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    if (host) return host.net.fetch(input, init)

    return window.fetch(input, init)
}

// Ответ на вопрос «есть ли у песни текст Яндекс Музыки». missing: Яндекс точно ответил «текста нет» (404) или
// не принял идентификатор (не песня каталога: свои и загруженные треки), повторять запрос не нужно.
export interface YandexLyricsResult {
    text: string | null
    missing: boolean
}

export async function fetchYandexLyrics(trackId: string, format: 'LRC' | 'TEXT' = 'LRC'): Promise<YandexLyricsResult> {
    // У песен каталога идентификатор — число; у загруженных треков он другой, и Яндекс такой запрос отклоняет.
    if (!/^\d+$/.test(trackId)) return { text: null, missing: true }

    if (!host) return { text: null, missing: false }

    try {
        const text = await host.resources.getLyrics(trackId, format)

        return text && text.trim() ? { text, missing: false } : { text: null, missing: true }
    } catch (error) {
        // 404 — обычный ответ для песни без текста, не ошибка: в консоль не пишем.
        const message = error instanceof Error ? error.message : String(error)

        return { text: null, missing: /status code 404|Invalid lyrics request/i.test(message) }
    }
}

// Состояние воспроизведения для плавной анимации: позиция, момент её получения и играет ли музыка.
// Читает только то, что уже пришло (без запроса к PulseSync), поэтому годится для вызова каждый кадр.
export interface PlaybackSample {
    seconds: number
    at: number
    playing: boolean
}

export function getPlaybackSample(): PlaybackSample | null {
    if (!host) return null

    const progress = progressCache
    const seconds =
        typeof progress === 'number'
            ? progress
            : progress && typeof (progress as PulseSyncProgressState).position === 'number'
              ? (progress as PulseSyncProgressState).position!
              : null

    return seconds === null ? null : { seconds, at: progressAt, playing: snapshot ? snapshot.isPlaying : false }
}

// Подписка на состояние плеера через SDK. null — SDK не подключён.
export function onHostPlayerChange(listener: (snapshot: PulseSyncPlayerSnapshot) => void): (() => void) | null {
    if (!host) return null

    playerListeners.add(listener)

    return () => {
        playerListeners.delete(listener)
    }
}

// Подписка на смену страницы приложения через SDK: слушатель получает адрес страницы (путь и параметры).
export function onHostRouteChange(listener: (path: string) => void): (() => void) | null {
    if (!host) return null

    try {
        return host.router.onChange((route) => listener(`${route.pathname}${route.search}`))
    } catch (error) {
        dwarn('[HokenSync] Не удалось подписаться на смену страницы:', error)
        return null
    }
}

// Управление плеером для страницы текста: следующий и предыдущий трек, лайк (вызовы через api.client).
export function nextTrack(): void {
    if (host) callHost(Promise.resolve(host.client.next()), 'next')
}

export function previousTrack(): void {
    if (host) callHost(Promise.resolve(host.client.previous()), 'previous')
}

// Лайк в SDK PulseSync работает только вместе с альбомом трека. Без него рантайм PulseSync падает с ошибкой
// «Cannot read properties of null (reading 'albumId')», и аддон останавливается целиком: эту ошибку из аддона перехватить
// нельзя. Поэтому без альбома в SDK не обращаемся совсем, а запасных вызовов «на текущий трек» нет.
export async function isTrackLiked(trackId: string, albumId?: string): Promise<boolean> {
    try {
        if (!host || !trackId || !albumId) return false

        return Boolean(await host.client.isTrackLiked(trackId, albumId))
    } catch {
        return false
    }
}

// true — плеер принял команду.
export async function setTrackLiked(trackId: string, liked: boolean, albumId?: string): Promise<boolean> {
    try {
        if (!host) return false

        if (!trackId || !albumId) {
            dwarn('[HokenSync] Лайк не поставлен: у трека не известен альбом', { trackId, albumId })

            return false
        }

        const options = { albumId }
        const accepted = Boolean(liked ? host.client.likeTrack(trackId, options) : host.client.unlikeTrack(trackId, options))

        dlog('[HokenSync] Лайк:', liked ? 'поставить' : 'снять', { trackId, albumId, принято: accepted })

        return accepted
    } catch (error) {
        dwarn('[HokenSync] Не удалось изменить лайк:', error)

        return false
    }
}

// Подписка на смену трека через SDK. null — SDK не подключён.
export function onHostTrackChange(listener: (track: PulseSyncTrackMeta | null) => void): (() => void) | null {
    if (!host) return null

    try {
        return host.player.onTrackChange(listener)
    } catch (error) {
        dwarn('[HokenSync] Не удалось подписаться на смену трека:', error)
        return null
    }
}

function readTrackMeta(): PulseSyncTrackMeta | undefined {
    return snapshot?.track ?? undefined
}

const MAX_STALE_BACK_SECONDS = 0.6

function progressSeconds(progress: unknown): number | null {
    if (typeof progress === 'number') return progress

    const position = progress && typeof progress === 'object' ? (progress as PulseSyncProgressState).position : undefined

    return typeof position === 'number' ? position : null
}

// Ответ отстаёт от текущей досчитанной позиции на ничтожно малое время (задержка ответа, не перемотка)?
function isStaleBehind(value: unknown, now: number): boolean {
    if (!snapshot?.isPlaying || progressAt <= 0) return false

    const current = progressSeconds(progressCache)
    const next = progressSeconds(value)

    if (current === null || next === null) return false

    const expected = current + (now - progressAt) / 1000

    return next < expected && expected - next <= MAX_STALE_BACK_SECONDS
}

// Позиция из последнего снимка плеера. Свежую позицию просим у PulseSync не чаще раза в PROGRESS_REFRESH_MS
// (и не больше одного запроса за раз): экраны разметки читают позицию каждый кадр, а каждый запрос — отдельный вызов getProgress.
function readProgress(minIntervalMs = PROGRESS_REFRESH_MS): number | PulseSyncProgressState | null | undefined {
    const now = performance.now()

    if (host && !progressRefreshing && now - progressRequestedAt >= minIntervalMs) {
        const api = host

        progressRefreshing = true
        progressRequestedAt = now
        api.client
            .getProgress()
            .then((value) => {
                if (host === api && value !== undefined) {
                    const arrived = performance.now()

                    // Ответ getProgress приходит с задержкой (десятки–сотни мс) и показывает позицию на момент замера, а не получения.
                    // Если плеер играет и ответ отстаёт от досчитанной позиции не больше чем на MAX_STALE_BACK_SECONDS,
                    // это задержка, а не перемотка: оставляем прежнюю точку отсчёта, иначе позиция (и строки текста) дёргается назад.
                    if (!isStaleBehind(value, arrived)) {
                        progressCache = value
                        progressAt = arrived
                    }
                }
            })
            .catch(() => {})
            .finally(() => {
                progressRefreshing = false
            })
    }

    return progressCache
}

// Есть ли откуда читать настройки аддона (SDK подключён).
export function canReadSettings(): boolean {
    return Boolean(host)
}

export function getAddonSettings(_addonName: string): AddonSettingsStore {
    if (host) return host.settings

    return {
        getCurrent: () => ({}),
        onChange: () => () => {},
    }
}

export function readBooleanSetting(settings: AddonSettings, key: string, fallback: boolean): boolean {
    return Boolean(unwrapSetting(settings[key], fallback))
}

export function readStringSetting(settings: AddonSettings, key: string, fallback: string): string {
    return String(unwrapSetting(settings[key], fallback))
}

function hasNativeLyricsInMeta(meta: unknown): boolean {
    if (!meta || typeof meta !== 'object') {
        return false
    }

    const record = meta as Record<string, unknown>

    return Boolean(
        record.isSyncLyricsAvailable ||
            record.isSyncLyricsAvailableWithOfflineFeature ||
            record.hasSyncLyrics ||
            record.lyricsAvailable,
    )
}

function normalizeCoverUrl(value: unknown): string | undefined {
    if (typeof value !== 'string') {
        return undefined
    }

    let url = value.trim()

    if (!url) {
        return undefined
    }

    if (url.startsWith('//')) {
        url = `https:${url}`
    } else if (!/^https?:\/\//i.test(url)) {
        url = `https://${url.replace(/^\/+/, '')}`
    }

    // Yandex может отдавать URI с шаблоном размера.
    url = url.replace(/%%/g, '300x300')

    return url
}

function getCoverUrl(
    track: unknown,
    queueMeta: unknown,
): string | undefined {
    const rawTrack =
        track && typeof track === 'object'
            ? track as Record<string, unknown>
            : {}

    const rawQueueMeta =
        queueMeta && typeof queueMeta === 'object'
            ? queueMeta as Record<string, unknown>
            : {}

    const trackAlbum =
        rawTrack.album &&
        typeof rawTrack.album === 'object'
            ? rawTrack.album as Record<string, unknown>
            : null

    const metaAlbum =
        rawQueueMeta.album &&
        typeof rawQueueMeta.album === 'object'
            ? rawQueueMeta.album as Record<string, unknown>
            : null

    const candidates = [
        rawTrack.coverUrl,
        rawTrack.coverUri,
        rawTrack.cover,

        trackAlbum?.coverUrl,
        trackAlbum?.coverUri,
        trackAlbum?.cover,

        rawQueueMeta.coverUrl,
        rawQueueMeta.coverUri,
        rawQueueMeta.cover,

        metaAlbum?.coverUrl,
        metaAlbum?.coverUri,
        metaAlbum?.cover,
    ]

    for (const candidate of candidates) {
        const url = normalizeCoverUrl(candidate)

        if (url) {
            return url
        }
    }

    return undefined
}

// Страница текста спрашивает текущую песню каждый кадр: пока в снимке плеера тот же объект трека, отдаём уже собранный результат.
const currentTrackCache = new WeakMap<object, CurrentTrack>()

export function getCurrentTrack(): CurrentTrack | null {
    try {
        const track = readTrackMeta()

        if (!track) {
            return null
        }

        const cachedTrack = currentTrackCache.get(track)

        if (cachedTrack) return cachedTrack

        const artist = track.artists?.[0]?.name ?? ''
        const firstArtistId = track.artists?.[0]?.id
        const duration =
            typeof track.durationMs === 'number'
                ? track.durationMs / 1000
                : typeof track.duration === 'number'
                  ? track.duration
                  : undefined

        const rawTrack = track as unknown as Record<string, unknown>

        const coverUrl = getCoverUrl(rawTrack, undefined)

        const hasNativeSyncLyrics = hasNativeLyricsInMeta(rawTrack)

        const lyricsAvailable = Boolean(rawTrack.lyricsAvailable || hasNativeSyncLyrics)

        const album = track.albums?.[0]
        const albumName = String(album?.title ?? album?.name ?? '').trim()

        const baseTitle = track.title ?? ''
        const version = typeof (track as { version?: unknown }).version === 'string' ? (track as { version?: string }).version!.trim() || undefined : undefined

        const result: CurrentTrack = {
            id: String(track.id),
            title: composeTitle(baseTitle, version),
            baseTitle,
            version,
            artist,
            artistId: firstArtistId != null ? String(firstArtistId) : undefined,
            artists: (track.artists ?? [])
                .map((item) => ({ id: item.id != null ? String(item.id) : undefined, name: String(item.name ?? '').trim() }))
                .filter((item) => item.name !== ''),
            duration,
            coverUrl,
            albumName: albumName || undefined,
            albumId: (album as { id?: string | number } | undefined)?.id != null ? String((album as { id?: string | number }).id) : undefined,
            hasNativeSyncLyrics,
            lyricsAvailable,
        }

        currentTrackCache.set(track, result)

        // Порядок исполнителей мог смениться: свой текст песни переносим под нынешний ключ (после записи в кэш, чтобы вызов не зациклился).
        try {
            migrateSavedKeys(result)
        } catch (error) {
            derror('[HokenSync] Не удалось перенести ключ текста:', error)
        }

        return result
    } catch (error) {
        derror('[HokenSync] Failed to get current track:', error)
        return null
    }
}

// Позиция в секундах. Пока музыка играет, позицию из последнего снимка досчитываем по времени, прошедшему с его получения,
// а свежее значение у PulseSync просим не чаще раза в PROGRESS_REFRESH_MS (см. readProgress).
// minIntervalMs — как часто можно просить свежую позицию (редким вызовам вроде остановки после трека хватает раза в секунду).
export function getProgressSeconds(minIntervalMs = PROGRESS_REFRESH_MS): number | null {
    try {
        const progress = readProgress(minIntervalMs)

        const seconds =
            typeof progress === 'number'
                ? progress
                : progress && typeof progress === 'object' && typeof (progress as PulseSyncProgressState).position === 'number'
                  ? (progress as PulseSyncProgressState).position!
                  : null

        if (seconds === null) return null

        if (!snapshot?.isPlaying || progressAt <= 0) return seconds

        const advanced = seconds + (performance.now() - progressAt) / 1000
        const meta = snapshot.track as { durationMs?: number; duration?: number } | null | undefined
        const duration = typeof meta?.durationMs === 'number' ? meta.durationMs / 1000 : meta?.duration

        return typeof duration === 'number' && duration > 0 ? Math.min(advanced, duration) : advanced
    } catch {
        return null
    }
}

export function setProgress(seconds: number): void {
    const value = Math.max(0, seconds)

    if (!host) return

    progressCache = value
    progressAt = performance.now()
    callHost(host.client.setProgress(value), 'setProgress')
}

export function play(): void {
    if (!host) return

    patchSnapshot({ isPlaying: true, status: 'playing' })
    callHost(host.client.play(), 'play')
}

export function pause(): void {
    if (!host) return

    patchSnapshot({ isPlaying: false, status: 'paused' })
    callHost(host.client.pause(), 'pause')
}

export function togglePlayPause(): void {
    if (!host) return

    if (snapshot) {
        const playing = !snapshot.isPlaying

        patchSnapshot({ isPlaying: playing, status: playing ? 'playing' : 'paused' })
    }

    callHost(host.client.togglePlayPause(), 'togglePlayPause')
}

const PLAYING_STATUSES = new Set(['playing', 'buffering'])

// Играет ли музыка: по последнему снимку плеера SDK.
export function isPlaying(): boolean {
    try {
        return snapshot ? snapshot.isPlaying || PLAYING_STATUSES.has(String(snapshot.status).toLowerCase()) : false
    } catch {
        return false
    }
}

export function getRepeatMode(): string | undefined {
    return snapshot?.repeatMode ?? undefined
}

export function setRepeatMode(mode: string): void {
    try {
        if (!host) return

        patchSnapshot({ repeatMode: mode })
        callHost(host.client.setRepeatMode(mode), 'setRepeatMode')
    } catch (error) {
        dwarn('[HokenSync] Не удалось изменить режим повтора:', error)
    }
}

// Чтение исходных данных Яндекс Музыки через PulseSync (треки, альбомы, исполнители, поиск); авторизацию выполняет хост.
// Нужно разрешение resource-read-v1 в манифесте. Форматы запросов в типах SDK не описаны, поэтому тип запроса свободный.
export function readResource(resource: string, method: string, request: Record<string, unknown>): Promise<unknown> {
    if (!host) return Promise.reject(new Error('SDK PulseSync не подключён'))

    return host.resources.read({ resource, method } as never, request)
}

// Страница, открытая сейчас (исполнитель, альбом, плейлист), и очередь: нужны только для диагностики.
export function readPageEntity(): Promise<unknown> {
    if (!host) return Promise.resolve(null)

    return host.client.getPageEntity({ includeArtistBrief: true })
}

export function readQueueSnapshot(): Promise<unknown> {
    return host ? host.client.getQueueSnapshot() : Promise.resolve(null)
}

// Включает песню по id через PulseSync. false — SDK не подключён.
export function playTrackById(trackId: string, options?: { albumId?: string }, onError?: (error: unknown) => void): boolean {
    if (!host) return false

    // Без объекта параметров SDK падает: «Cannot read properties of null (reading 'albumId')». Передаём пустой объект.
    callHost(host.client.playTrackById(trackId, options ?? {}), 'playTrackById', onError)

    return true
}

// Ставит песню в очередь: 'next' — следом за текущей, 'last' — в конец. albumId помогает Яндекс Музыке понять, откуда песня.
export function addTrackToQueueById(trackId: string, options?: { albumId?: string; position?: 'next' | 'last' }): boolean {
    if (!host) return false

    callHost(host.client.addTrackToQueueById(trackId, options ?? {}), 'addTrackToQueueById')

    return true
}

// --- Плейлисты ---
export interface PlaylistTrack {
    id: string
    albumId?: string
}

// Токен Яндекс Музыки от SDK, если он его отдаёт. Вызываются только методы чтения вида getToken и т.п. (не set/clear/revoke).
// В журнал пишутся названия методов, но не сами значения.
export async function findHostToken(): Promise<string | null> {
    if (!host) return null

    for (const [owner, target] of [
        ['client', host.client],
        ['resources', host.resources],
    ] as const) {
        const record = target as unknown as Record<string, unknown>
        const names = listMethods(target)

        dlog(`[HokenSync ПЛЕЙЛИСТ] SDK ${owner}: методы про доступ:`, names.filter((name) => /token|oauth|auth|account|session/i.test(name)))

        for (const name of names) {
            if (!/^(get|read|fetch|load)\w*(token|oauth)/i.test(name) || typeof record[name] !== 'function') continue

            try {
                const value = (await (record[name] as () => Promise<unknown>).call(target)) as unknown
                const object = (value ?? {}) as Record<string, unknown>
                const token = typeof value === 'string' ? value : (object.accessToken ?? object.access_token ?? object.token)

                if (typeof token === 'string' && token.length > 10) {
                    dlog(`[HokenSync ПЛЕЙЛИСТ] токен получен от SDK: ${owner}.${name}`)
                    return token
                }
            } catch {
                // Метод не подошёл: пробуем следующий.
            }
        }
    }

    return null
}

// --- Громкость ---
// В состоянии плеера Яндекс Музыки лежит линейное усиление, а setVolume принимает положение ползунка
// (громкость «по слуху»): усиление = 0.01 ^ (1 - положение). Наружу отдаём положение ползунка 0–1.
const VOLUME_INTERVAL_MS = 100

function sliderVolume(gain: unknown): number | null {
    if (typeof gain !== 'number' || !Number.isFinite(gain)) return null
    if (gain <= 0) return 0

    return Math.min(1, Math.max(0, 1 - Math.log(Math.max(gain, 0.01)) / Math.log(0.01)))
}

export function getVolume(): number | null {
    return snapshot ? sliderVolume(snapshot.volume) : null
}

let pendingVolume: number | null = null
let volumeTimer: ReturnType<typeof setTimeout> | null = null
let lastVolumeAt = Number.NEGATIVE_INFINITY

function flushVolume(): void {
    volumeTimer = null

    if (pendingVolume === null) return

    const volume = pendingVolume

    pendingVolume = null
    lastVolumeAt = Date.now()

    if (!host) return

    patchSnapshot({ volume: volume <= 0 ? 0 : Math.pow(0.01, 1 - volume) })
    callHost(Promise.resolve(host.client.setVolume(volume)), 'setVolume')
}

// Ползунок шлёт значение на каждое движение мыши, а PulseSync ограничивает число вызовов — отправляем не чаще
// раза в 100 мс, последнее значение всегда доходит.
export function setVolume(volume: number): void {
    pendingVolume = Math.min(1, Math.max(0, volume))

    if (volumeTimer !== null) return

    volumeTimer = setTimeout(flushVolume, Math.max(0, lastVolumeAt + VOLUME_INTERVAL_MS - Date.now()))
}
