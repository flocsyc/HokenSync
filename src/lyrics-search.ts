import { isSameLyrics } from './lyrics-similarity'
import { FULL_WORDS_COVERAGE, parseLyricsfileWords, wordCoverage } from './lyricsfile'
import { dlog, derror, isDebugEnabled } from './log'
import { hostFetch } from './pulsesync'
import { artistsOverlap, normalizeKeyPart as normalize, normalizeTitle } from './keys'

export interface LyricsSearchTrack {
    title: string
    artist: string
    duration?: number
    // Название у Яндекса без пометки, если title — это название вместе с пометкой.
    baseTitle?: string
    // Пометка к названию у Яндекса («Original Mix», «Live At …»): в LRCLIB она часто вписана прямо в название.
    version?: string
}

export interface LrclibCandidate {
    id?: number | string
    lyricsId?: number | string
    trackName?: string
    artistName?: string
    albumName?: string
    duration?: number
    plainLyrics?: string | null
    syncedLyrics?: string | null
    instrumental?: boolean
    // Пословная разметка в формате Lyricsfile (YAML) и пометка, что она есть.
    lyricsfile?: string | null
    hasWordSync?: boolean
}

export interface LyricsSearchResult {
    candidate: LrclibCandidate
    score: number
    method: 'get' | 'search-artist' | 'search-clean' | 'search-translit' | 'search-title'
}

const LRCLIB_BASE_URL = 'https://lrclib.net/api'
const REQUEST_TIMEOUT_MS = 8000

// Запросы к LRCLIB идут через сеть PulseSync: доступ к lrclib.net разрешён аддону в allowedUrls (addon.config.mjs).
const nativeFetch = hostFetch

// Лимит запросов LRCLIB (429). Сервер не сообщает, когда ограничение снимется,
// поэтому срок ориентировочный; успешный ответ снимает лимит раньше.
// 429 приходят вперемешку с нормальными ответами, поэтому лимит это не окно времени.
// Он включается после нескольких 429 подряд (от любых запросов к LRCLIB) и снимается первым нормальным ответом.
const SEARCH_LIMIT_HITS = 3
// На случай, если запросов больше не будет: тогда баннер уберётся сам.
const SEARCH_LIMIT_MS = 60 * 1000

type SearchLimitListener = (until: number | null) => void

const searchLimitListeners = new Set<SearchLimitListener>()
let searchLimitUntil: number | null = null
// Сколько 429 подряд получено без единого нормального ответа между ними.
let searchLimitHits = 0

// Сообщает о статусе ответа LRCLIB. Вызывается и поиском HokenSync, и перехватчиком запросов PulseSync.
export function reportSearchStatus(status: number): void {
    if (status === 429) {
        searchLimitHits += 1

        if (searchLimitHits >= SEARCH_LIMIT_HITS) setSearchLimit(Date.now() + SEARCH_LIMIT_MS)
    } else if ((status >= 200 && status < 300) || status === 404) {
        searchLimitHits = 0
        setSearchLimit(null)
    }
}

export function getSearchLimitUntil(): number | null {
    return searchLimitUntil
}

export function onSearchLimitChange(listener: SearchLimitListener): () => void {
    searchLimitListeners.add(listener)

    return () => {
        searchLimitListeners.delete(listener)
    }
}

function setSearchLimit(until: number | null): void {
    // Лимита не было и нет: подписчиков не беспокоим.
    if (until === null && searchLimitUntil === null) return

    searchLimitUntil = until

    for (const listener of searchLimitListeners) {
        // Ошибка в UI не должна превращаться в ошибку поиска.
        try {
            listener(until)
        } catch (error) {
            derror('[HokenSync] Ошибка в обработчике лимита запросов:', error)
        }
    }
}

function cleanTitle(value: unknown): string {
    return String(value ?? '')
        .replace(/[\[(].*?[\])]/g, ' ')
        .replace(/\s+(?:feat\.?|ft\.?|featuring|x|х|×|&|\+|prod\.?|with)\s+.*$/iu, '')
        .replace(/\s{2,}/g, ' ')
        .trim()
}

function hasLyrics(candidate: LrclibCandidate): boolean {
    return Boolean(
        !candidate.instrumental &&
        (candidate.syncedLyrics?.trim() || candidate.plainLyrics?.trim()),
    )
}

function titleScore(requested: string, candidate: string): number {
    return rawTitleScore(requested, candidate)
}

// Оценка названия трека: title содержит пометку («Кофе (Live At …)»), поэтому записи с пометкой совпадают точно, а записи без
// неё (оригинал) — по названию без пометки. Что это другая версия, решает versionMatches.
function trackTitleScore(track: LyricsSearchTrack, candidateName: string): number {
    const full = titleScore(track.title, candidateName)

    return track.baseTitle && track.baseTitle !== track.title ? Math.max(full, titleScore(track.baseTitle, candidateName)) : full
}

// У песни есть пометка — в названии записи она тоже должна быть. Иначе это, скорее всего, другая версия (оригинал у концертной).
function versionMatches(track: LyricsSearchTrack, candidateName: string): boolean {
    const version = normalize(track.version)

    return version === '' || normalize(candidateName).includes(version)
}

function rawTitleScore(requested: string, candidate: string): number {
    const exactRequested = normalize(requested)
    const exactCandidate = normalize(candidate)

    if (!exactRequested || !exactCandidate) {
        return 0
    }

    if (exactRequested === exactCandidate) {
        return 100
    }

    const baseRequested = normalizeTitle(requested)
    const baseCandidate = normalizeTitle(candidate)

    if (baseRequested && baseRequested === baseCandidate) {
        return 85
    }

    const cleanRequested = normalize(cleanTitle(requested))

    if (cleanRequested && cleanRequested === normalize(cleanTitle(candidate))) {
        return 75
    }

    return 0
}

// Кириллица в латиницу: в LRCLIB «Нервы» часто записаны как «Nervy». Приближённо, но для имён хватает.
const CYRILLIC_TO_LATIN: Record<string, string> = {
    а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z', и: 'i', й: 'y',
    к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f',
    х: 'kh', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'sch', ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya',
}

function translit(value: string): string {
    return value.replace(/[а-яё]/g, (char) => CYRILLIC_TO_LATIN[char] ?? char)
}

// 40 — точное совпадение, 35 — совпадение после транслитерации, 30 — частичное
// («A» и «A feat. B», общий участник), в том числе после транслитерации. Частичного совпадения
// достаточно для уверенного варианта (порог 30), если совпали название и длительность.
function artistScore(requested: string, candidate: string): number {
    const a = normalize(requested)
    const b = normalize(candidate)

    if (!a || !b) {
        return 0
    }

    if (a === b) {
        return 40
    }

    const ta = translit(a)
    const tb = translit(b)

    if (ta === tb) {
        return 35
    }

    if (
        artistsOverlap(requested, candidate) ||
        artistsOverlap(translit(requested.toLowerCase()), translit(candidate.toLowerCase()))
    ) {
        return 30
    }

    return 0
}

function durationScore(requested: number | undefined, candidate: number | undefined): number {
    if (
        requested === undefined ||
        candidate === undefined ||
        !Number.isFinite(requested) ||
        !Number.isFinite(candidate)
    ) {
        return 0
    }

    const difference = Math.abs(requested - candidate)

    if (difference <= 1) return 35
    if (difference <= 2) return 25
    if (difference <= 5) return 10
    if (difference <= 10) return -10
    return -30
}

// Насколько могут отличаться длительности кавера и оригинала, чтобы считать их одной песней.
const SAME_RECORDING_SECONDS = 4
// Название должно быть похоже хотя бы настолько, чтобы результат вообще проверялся по строкам текста.
const LOOSE_MIN_TITLE_SCORE = 85

function isCloseInDuration(track: LyricsSearchTrack, candidate: LrclibCandidate): boolean {
    return (
        typeof track.duration === 'number' &&
        typeof candidate.duration === 'number' &&
        Math.abs(track.duration - candidate.duration) <= SAME_RECORDING_SECONDS
    )
}

function lyricsScore(candidate: LrclibCandidate): number {
    if (candidate.syncedLyrics?.trim()) return 40
    if (candidate.plainLyrics?.trim()) return 5
    return 0
}

export function scoreCandidate(track: LyricsSearchTrack, candidate: LrclibCandidate): number {
    if (!hasLyrics(candidate)) {
        return Number.NEGATIVE_INFINITY
    }

    const title = trackTitleScore(track, candidate.trackName ?? '')

    if (title === 0) {
        return Number.NEGATIVE_INFINITY
    }

    const artist = artistScore(track.artist, candidate.artistName ?? '')
    const duration = durationScore(track.duration, candidate.duration)

    // То же название, но другой исполнитель и непохожая длительность: это чужая песня. Исключение — кавер или перевыпуск
    // той же песни под другим исполнителем (в LRCLIB текст лежит у оригинала): название совпало точно, а длительность
    // отличается не больше чем на SAME_RECORDING_SECONDS. Так ищет и встроенный в PulseSync поиск текстов.
    const sameRecording = title >= 100 && isCloseInDuration(track, candidate)

    if (artist === 0 && duration < 25 && !sameRecording) {
        return Number.NEGATIVE_INFINITY
    }

    return title + artist + duration + lyricsScore(candidate)
}

function makeUrl(
    endpoint: 'get' | 'search',
    params: Record<string, string>,
): string {
    const url = new URL(`${LRCLIB_BASE_URL}/${endpoint}`)

    for (const [key, value] of Object.entries(params)) {
        if (value !== '') {
            url.searchParams.set(key, value)
        }
    }

    return url.href
}

// Все запросы HokenSync к LRCLIB идут по одному, с короткой паузой между ними:
// поиск, ручной «Найти текст» и автопоиск разных треков не накладываются друг на друга.
const REQUEST_GAP_MS = 400
let requestQueue: Promise<unknown> = Promise.resolve()

function fetchJson(url: string): Promise<unknown> {
    const run = requestQueue.then(() => fetchJsonNow(url))
    // Пауза после любого исхода, в том числе после ошибки; сама очередь при ошибке не рвётся.
    requestQueue = run
        .catch(() => undefined)
        .then(() => new Promise((resolve) => setTimeout(resolve, REQUEST_GAP_MS)))

    return run
}

async function fetchJsonNow(url: string): Promise<unknown> {
    const startedAt = performance.now()

    dlog('[HokenSync SEARCH] Запрос:', url)

    try {
        const response = await nativeFetch(url, {
            credentials: 'omit',
            signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        })

        dlog(
            '[HokenSync SEARCH] Ответ:',
            response.status,
            Math.round(performance.now() - startedAt) + ' ms',
        )

        reportSearchStatus(response.status)

        // 404 — песни в LRCLIB нет. Это не сбой сети.
        if (response.status === 404) {
            return null
        }

        if (!response.ok) {
            throw new Error(`LRCLIB ${response.status}`)
        }

        return response.json()
    } catch (error) {
        dlog(
            '[HokenSync SEARCH] Ошибка:',
            Math.round(performance.now() - startedAt) + ' ms',
            error,
        )

        throw error
    }
}

// Одна запись LRCLIB по её номеру (для консольной команды hokenExport).
export async function fetchLrclibRecord(id: number | string): Promise<LrclibCandidate | null> {
    const data = await fetchJson(`${LRCLIB_BASE_URL}/get/${encodeURIComponent(String(id))}`)

    return data && typeof data === 'object' ? (data as LrclibCandidate) : null
}

async function fetchGet(track: LyricsSearchTrack): Promise<LrclibCandidate[]> {
    const params: Record<string, string> = {
        track_name: track.title,
        artist_name: track.artist,
    }

    if (typeof track.duration === 'number' && Number.isFinite(track.duration)) {
        params.duration = String(Math.round(track.duration))
    }

    const data = await fetchJson(makeUrl('get', params))

    if (!data || typeof data !== 'object') {
        return []
    }

    return [data as LrclibCandidate]
}

async function fetchSearch(params: Record<string, string>): Promise<LrclibCandidate[]> {
    const data = await fetchJson(makeUrl('search', params))

    if (!Array.isArray(data)) {
        return []
    }

    return data.filter(
        (item): item is LrclibCandidate => Boolean(item && typeof item === 'object'),
    )
}

const MIN_CONFIDENT_SCORE = 130

interface SearchAttempt {
    method: LyricsSearchResult['method']
    request: () => Promise<LrclibCandidate[]>
}

// Список запросов к LRCLIB для трека: от самого точного к самым широким.
function buildAttempts(track: LyricsSearchTrack): SearchAttempt[] {
    const clean = cleanTitle(track.title)
    const latinArtist = translit(track.artist.toLowerCase())

    return [
        { method: 'get', request: () => fetchGet(track) },
        {
            method: 'search-artist',
            request: () => fetchSearch({ track_name: track.title, artist_name: track.artist }),
        },
        // Чистое название («Дофамин» вместо «Дофамин x Oohc»), если оно отличается от исходного.
        ...(clean && clean !== track.title.trim()
            ? [{
                method: 'search-clean' as const,
                request: () => fetchSearch({ track_name: clean, artist_name: track.artist }),
            }]
            : []),
        // Артист кириллицей: ищем и под латинской записью («Нервы» → «nervy»).
        ...(/[а-яё]/i.test(track.artist) && latinArtist !== track.artist.toLowerCase()
            ? [{
                method: 'search-translit' as const,
                request: () => fetchSearch({ track_name: clean || track.title, artist_name: latinArtist }),
            }]
            : []),
        {
            method: 'search-title',
            request: () => fetchSearch({ track_name: track.title }),
        },
        // Название без пометки: так могут быть записаны и оригинал, и сама эта версия.
        ...(track.baseTitle && track.baseTitle !== track.title
            ? [
                  {
                      method: 'search-title' as const,
                      request: () => fetchSearch({ track_name: track.baseTitle! }),
                  },
              ]
            : []),
    ]
}

export async function searchLyrics(
    track: LyricsSearchTrack,
): Promise<LyricsSearchResult | null> {
    const attempts = buildAttempts(track)

    let best: LyricsSearchResult | null = null
    let failed = 0
    let lastError: unknown = null

    for (const attempt of attempts) {
        try {
            const items = await attempt.request()

            dlog(
                '[HokenSync SEARCH] Кандидатов:',
                attempt.method,
                items.length,
                'подходит:',
                items.filter((item) => scoreCandidate(track, item) !== Number.NEGATIVE_INFINITY).length,
            )

            for (const candidate of items) {
                const score = scoreCandidate(track, candidate)

                if (score === Number.NEGATIVE_INFINITY) {
                    continue
                }

                const result: LyricsSearchResult = {
                    candidate,
                    score,
                    method: attempt.method,
                }

                if (!best || score > best.score) {
                    best = result
                }

                // Уверенный результат без таймкодов не останавливает поиск: в следующих запросах может быть версия с таймкодами.
                if (score >= MIN_CONFIDENT_SCORE && result.candidate.syncedLyrics?.trim()) {
                    dlog('[HokenSync] Собственный поиск LRCLIB:', track.artist, '-', track.title, {
                        score: result.score,
                        method: result.method,
                        trackName: result.candidate.trackName,
                        artistName: result.candidate.artistName,
                        duration: result.candidate.duration,
                        hasSyncedLyrics: Boolean(result.candidate.syncedLyrics),
                    })

                    return result
                }
            }
        } catch (error) {
            // Переходим к следующему способу поиска. Два сбоя подряд: сайт недоступен, остальные запросы не ждём.
            failed += 1
            lastError = error

            if (failed >= 2) break
        }
    }

    // Нет результата и запросы не прошли: это «нет связи», а не «песни нет».
    if (!best && failed >= 2) {
        throw lastError
    }

    dlog('[HokenSync] Собственный поиск LRCLIB:', track.artist, '-', track.title,
        best
            ? {
                score: best.score,
                method: best.method,
                trackName: best.candidate.trackName,
                artistName: best.candidate.artistName,
                duration: best.candidate.duration,
                hasSyncedLyrics: Boolean(best.candidate.syncedLyrics),
            }
            : 'ничего подходящего',
    )

    return best
}

// ---------------------------------------------------------------------------
// Все подходящие варианты текста (для выбора пользователем и для автоподстановки)
// ---------------------------------------------------------------------------

export interface LyricsVariant {
    candidate: LrclibCandidate
    score: number
    method: LyricsSearchResult['method']
    synced: boolean
    // Строки LRC с пустым текстом: отмеченные проигрыши (и конец последней строки).
    breaks: number
    // Название, артист и длительность совпадают настолько, что такой текст можно подставлять сам.
    confident: boolean
    // Доля строк с текстом, у которых есть слова из пословной разметки (0 — слов нет, 1 — слова у всех строк).
    wordCoverage: number
}

function countBreaks(synced: string): number {
    const flags = synced
        .split(/\r?\n/)
        .filter((line) => line.trim())
        .map((line) => /^\[\d{1,3}:\d{2}(?:\.\d+)?\]\s*\u200B?\s*$/.test(line))

    const total = flags.filter(Boolean).length

    // Пустая строка в самом конце: это конец последней строки, а не проигрыш.
    return flags.length && flags[flags.length - 1] ? total - 1 : total
}

// Для журнала: чем записи LRCLIB отличаются по времени (без текста песни, только числа). Сравнивая записи одной песни, видно,
// у какой из них строки стоят не там (другая версия трека или сдвиг разметки).
export function describeVariantTimes(variant: LyricsVariant, trackDuration?: number): string {
    const starts: number[] = []

    for (const line of (variant.candidate.syncedLyrics ?? '').split(/\r?\n/)) {
        const match = /^\[(\d{1,3}):(\d{2}(?:\.\d+)?)\]\s*(.*)$/.exec(line)

        if (match && match[3].replace(/\u200B/g, '').trim()) starts.push(Number(match[1]) * 60 + Number(match[2]))
    }

    const first = starts.slice(0, 4).map((value) => value.toFixed(2)).join(' ')
    const last = starts.length ? starts[starts.length - 1].toFixed(2) : '—'
    const length = variant.candidate.duration

    return `№${variant.candidate.id ?? '?'} «${variant.candidate.trackName ?? ''}» — ${variant.candidate.artistName ?? ''}: запись ${length ?? '?'} с (трек ${trackDuration ?? '?'} с), строк с текстом ${starts.length}, первые строки ${first || '—'}, последняя ${last}; слова: ${variant.candidate.hasWordSync || variant.candidate.lyricsfile ? 'есть' : 'нет'}; уверенный: ${variant.confident ? 'да' : 'нет'}`
}

function candidateWordCoverage(candidate: LrclibCandidate, synced: string): number {
    if (!synced || !candidate.lyricsfile || !candidate.lyricsfile.includes('words:')) return 0

    return wordCoverage(synced, parseLyricsfileWords(candidate.lyricsfile))
}

// Слова размечены только у части строк: подсветка шла бы то по словам, то по строкам.
export function hasPartialWords(variant: LyricsVariant): boolean {
    return variant.wordCoverage > 0 && variant.wordCoverage < FULL_WORDS_COVERAGE
}

export function toVariant(
    track: LyricsSearchTrack,
    candidate: LrclibCandidate,
    score: number,
    method: LyricsSearchResult['method'],
): LyricsVariant {
    const synced = candidate.syncedLyrics?.trim() ?? ''
    const title = trackTitleScore(track, candidate.trackName ?? '')
    const artist = artistScore(track.artist, candidate.artistName ?? '')
    const duration = durationScore(track.duration, candidate.duration)

    return {
        candidate,
        score,
        method,
        synced: Boolean(synced),
        breaks: countBreaks(synced),
        wordCoverage: candidateWordCoverage(candidate, synced),
        // Длительность неизвестна (оценка 0) — уверенным вариант не считается. Кавер или перевыпуск той же песни
        // (точное название и длительность в пределах SAME_RECORDING_SECONDS) тоже уверенный: иначе он никогда
        // не подставлялся бы сам, а оставался бы только в списке версий.
        confident:
            Boolean(synced) &&
            versionMatches(track, candidate.trackName ?? '') &&
            ((title >= 85 && artist >= 30 && duration >= 25) || (title >= 100 && isCloseInDuration(track, candidate))),
    }
}

// Исполнитель совпал (а не только название и длительность).
export function isArtistMatched(track: LyricsSearchTrack, variant: LyricsVariant): boolean {
    return artistScore(track.artist, variant.candidate.artistName ?? '') >= 30
}

// Кавер-правило (точное название и длительность ±4 с при другом исполнителе) само по себе ничего не доказывает: у частых
// названий найдётся чужая песня подходящей длины. Такой вариант остаётся «уверенным» только если его текст совпал по строкам
// с текстом уверенного варианта, где исполнитель совпал. Иначе он виден в списке версий, но сам не подставляется.
export function demoteUnverifiedCovers(track: LyricsSearchTrack, variants: LyricsVariant[]): void {
    const anchors = variants.filter((variant) => variant.confident && isArtistMatched(track, variant))

    for (const variant of variants) {
        if (!variant.confident || isArtistMatched(track, variant)) continue

        const own = lyricsOf(variant.candidate)

        variant.confident = anchors.some((anchor) => isSameLyrics(lyricsOf(anchor.candidate), own))
    }
}

function variantKey(candidate: LrclibCandidate): string {
    return candidate.id !== undefined
        ? `id:${candidate.id}`
        : `${normalize(candidate.artistName)}|${normalize(candidate.trackName)}|${candidate.duration ?? ''}`
}

// Сначала тексты с таймкодами; среди равных выше те, где отмечены проигрыши.
function sortVariants(items: LyricsVariant[]): LyricsVariant[] {
    const rank = (item: LyricsVariant): number => item.score + (item.breaks > 0 ? 3 : 0) + Math.round(item.wordCoverage * 12)

    return items.sort((a, b) => Number(b.synced) - Number(a.synced) || rank(b) - rank(a))
}

function lyricsOf(candidate: LrclibCandidate): string {
    return candidate.syncedLyrics?.trim() || candidate.plainLyrics?.trim() || ''
}

// Результаты с подходящим названием, которые отбросила оценка (другой исполнитель, другая длительность). Оставляем те, чей
// текст совпал по строкам с текстом уверенного варианта, то есть это та же песня. Если уверенных нет, сверять не с чем:
// оставляем самую большую группу текстов, похожих друг на друга (не меньше двух).
export function verifyLooseCandidates(strict: LyricsVariant[], pool: LrclibCandidate[]): LrclibCandidate[] {
    const known = new Set(strict.map((variant) => variantKey(variant.candidate)))
    const fresh = pool.filter((candidate) => !known.has(variantKey(candidate)) && lyricsOf(candidate))

    if (!fresh.length) return []

    const references = strict.filter((variant) => variant.confident).map((variant) => lyricsOf(variant.candidate))

    if (references.length) {
        return fresh.filter((candidate) => references.some((reference) => isSameLyrics(reference, lyricsOf(candidate))))
    }

    const all = [...strict.map((variant) => variant.candidate), ...fresh]
    let best: LrclibCandidate[] = []

    for (const seed of all) {
        const group = all.filter((other) => other === seed || isSameLyrics(lyricsOf(seed), lyricsOf(other)))

        if (group.length > best.length) best = group
    }

    return best.length >= 2 ? best.filter((candidate) => fresh.includes(candidate)) : []
}

// Как searchLyrics, но без раннего выхода: собирает все подходящие варианты из всех запросов.
// Пустой список — песни в LRCLIB нет. Исключение — запросы не прошли (нет связи, сервер недоступен).
export async function searchLyricsAll(track: LyricsSearchTrack, stopAtConfident = false): Promise<LyricsVariant[]> {
    const variants = new Map<string, LyricsVariant>()
    // Подходящее название, но оценка отбросила (другой исполнитель или длительность): проверяется по строкам текста.
    const loose = new Map<string, { candidate: LrclibCandidate; method: LyricsSearchResult['method'] }>()
    let failed = 0
    let lastError: unknown = null

    for (const attempt of buildAttempts(track)) {
        try {
            const items = await attempt.request()

            for (const candidate of items) {
                const score = scoreCandidate(track, candidate)

                if (score === Number.NEGATIVE_INFINITY) {
                    if (trackTitleScore(track, candidate.trackName ?? '') >= LOOSE_MIN_TITLE_SCORE && lyricsOf(candidate)) {
                        loose.set(variantKey(candidate), { candidate, method: attempt.method })
                    }

                    continue
                }

                const key = variantKey(candidate)
                const existing = variants.get(key)

                if (!existing || score > existing.score) {
                    variants.set(key, toVariant(track, candidate, score, attempt.method))
                }
            }

            dlog('[HokenSync SEARCH] Варианты:', attempt.method, items.length, 'всего подходит:', variants.size)
            if (isDebugEnabled()) for (const variant of variants.values()) dlog(`[HokenSync SEARCH] ${describeVariantTimes(variant, track.duration)}`)

            // Автопоиску хватает первого уверенного совпадения: остальные запросы только нагружают LRCLIB.
            // Останавливаемся только на уверенном варианте с совпавшим исполнителем: кавер-вариант ещё нужно сверить по строкам.
            // Если у такого варианта слова размечены только у части строк, ищем дальше: среди других записей может быть полная.
            if (stopAtConfident && [...variants.values()].some((variant) => variant.confident && isArtistMatched(track, variant) && !hasPartialWords(variant))) break
        } catch (error) {
            failed += 1
            lastError = error

            if (failed >= 2) break
        }
    }

    if (!variants.size && failed >= 2) throw lastError

    // Другие исполнители и длительности с тем же названием: берём те, где текст совпал по строкам (та же песня).
    const accepted = verifyLooseCandidates([...variants.values()], [...loose.values()].map((entry) => entry.candidate))

    for (const candidate of accepted) {
        const key = variantKey(candidate)
        const method = loose.get(key)?.method ?? 'search-title'

        variants.set(key, toVariant(track, candidate, trackTitleScore(track, candidate.trackName ?? '') + lyricsScore(candidate), method))
    }

    dlog('[HokenSync SEARCH] Проверка по строкам текста: подошло', accepted.length, 'из', loose.size)

    const result = [...variants.values()]

    demoteUnverifiedCovers(track, result)

    return sortVariants(result)
}