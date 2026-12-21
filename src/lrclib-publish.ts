import { t } from './i18n'
import { dlog, dwarn } from './log'
import { hostFetch } from './pulsesync'
import type { WordLine } from './lyricsfile'
import { buildLyricsfile } from './lyricsfile-export'
// Публикация своих текстов в LRCLIB.
// Как устроено у LRCLIB: аккаунтов нет, вместо них перед каждой публикацией нужно решить задачу (proof of work):
// 1) POST /api/request-challenge → { prefix, target };
// 2) подобрать nonce, при котором SHA-256 от строки prefix + nonce (в hex) не больше target;
// 3) POST /api/publish с заголовком X-Publish-Token: "prefix:nonce" и данными песни.
// Один токен — одна публикация. Удалить или изменить опубликованный текст потом нельзя.

const LRCLIB_API = 'https://lrclib.net/api'
// Адрес своего прокси для отправки (POST /publish). LRCLIB не разрешает заголовок X-Publish-Token в запросах из браузера (CORS),
// а сеть PulseSync работает как браузер, поэтому напрямую отправка невозможна. Прокси принимает запрос и сам передаёт его в LRCLIB.
// Пусто — отправка идёт напрямую (и заканчивается ошибкой CORS). Адрес прокси нужно добавить и в allowedUrls в addon.config.mjs.
const PUBLISH_PROXY_URL = 'https://lrclib-proxy.hokensync.workers.dev'
const PUBLISH_PROXY_PATH = '/publish'
const REQUEST_TIMEOUT_MS = 20000
// Сколько времени даём на решение задачи: дальше считаем, что что-то не так с целью, и не греем машину впустую.
const SOLVE_TIMEOUT_MS = 10 * 60 * 1000

// Свой fetch, без перехватчика HokenSync: он трогает только GET-запросы get/search, но так надёжнее.
const nativeFetch = hostFetch

export interface PublishInput {
    title: string
    artist: string
    album: string
    duration: number
    lrc: string
    // Пословная разметка: если задана, вместе с LRC уходит Lyricsfile (поле lyricsfile). Не задана — только LRC.
    words?: readonly WordLine[]
}

export interface PublishProgress {
    stage: 'challenge' | 'solving' | 'sending'
    // Сколько вариантов nonce уже проверено (на этапе solving).
    attempts?: number
}

export class PublishError extends Error {
    readonly kind: 'network' | 'server' | 'rejected' | 'limit' | 'blocked'

    constructor(message: string, kind: 'network' | 'server' | 'rejected' | 'limit' | 'blocked') {
        super(message)
        this.kind = kind
    }
}

// ---------- Подготовка текста ----------

const TIME_TAG = /^\[(\d{1,3}):(\d{2}(?:\.\d+)?)\]/

// Перед публикацией текст приводится к обычному LRC: метки слов <мм:сс.хх> (расширенный LRC) снимаются, строка с несколькими
// таймкодами подряд («[00:01.00][00:20.00] припев») разворачивается в отдельные строки. Иначе в LRCLIB ушёл бы мусор, который
// потом не удалить.
function toPlainLrcLines(lrc: string): string[] {
    const lines: Array<{ time: number; raw: string }> = []
    let expanded = false

    for (const raw of lrc.split(/\r?\n/)) {
        const clean = raw.replace(/<\d{1,3}:\d{2}(?:\.\d+)?>/g, '').replace(/[ \t]{2,}/g, ' ')
        const match = clean.match(/^((?:\[\d{1,3}:\d{2}(?:\.\d+)?\]\s*)+)(.*)$/)

        if (!match) {
            lines.push({ time: Number.NaN, raw: clean })

            continue
        }

        const stamps = match[1].match(/\[\d{1,3}:\d{2}(?:\.\d+)?\]/g) ?? []

        if (stamps.length > 1) expanded = true

        for (const stamp of stamps) {
            const [minutes, seconds] = stamp.slice(1, -1).split(':')

            lines.push({ time: Number(minutes) * 60 + Number(seconds), raw: `${stamp} ${match[2]}` })
        }
    }

    // Развёрнутые строки возвращаем на место по времени (стабильно); без разворота порядок файла не меняем.
    const ordered = expanded ? lines.map((line, index) => ({ line, index })).sort((a, b) => (a.line.time || 0) - (b.line.time || 0) || a.index - b.index).map(({ line }) => line) : lines

    return ordered.map((line) => line.raw)
}

// Синхронизированный текст: только строки с таймкодами, без служебных меток. Проигрыши — пустые строки с таймкодом.
export function toSyncedLyrics(lrc: string): string {
    return toPlainLrcLines(lrc)
        .map((line) => line.replace(/\u200B/g, '').trimEnd())
        .filter((line) => TIME_TAG.test(line))
        .map((line) => {
            const match = line.match(/^(\[\d{1,3}:\d{2}(?:\.\d+)?\])\s*(.*)$/)

            return match ? (match[2].trim() ? `${match[1]} ${match[2].trim()}` : `${match[1]} `) : line
        })
        .join('\n')
}

// Обычный текст: те же строки без таймкодов и без пустых проигрышей.
export function toPlainLyrics(lrc: string): string {
    return toPlainLrcLines(lrc)
        .filter((line) => TIME_TAG.test(line))
        .map((line) => line.replace(/^\[\d{1,3}:\d{2}(?:\.\d+)?\]\s*/, '').replace(/\u200B/g, '').trim())
        .filter(Boolean)
        .join('\n')
}

// ---------- SHA-256 ----------
// Своя реализация вместо crypto.subtle: subtle асинхронный и на миллионах маленьких хешей в разы медленнее.

const K = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
])

const W = new Uint32Array(64)
const H = new Uint32Array(8)

// Хеш сообщения в out (8 слов). Буфер block переиспользуется, чтобы не создавать мусор на каждой попытке.
let block = new Uint8Array(128)

function sha256(message: Uint8Array, length: number, out: Uint32Array): void {
    const blocks = Math.ceil((length + 9) / 64)
    const total = blocks * 64

    if (block.length < total) block = new Uint8Array(total)

    block.fill(0, 0, total)
    block.set(message.subarray(0, length))
    block[length] = 0x80

    const bits = length * 8
    block[total - 4] = (bits >>> 24) & 0xff
    block[total - 3] = (bits >>> 16) & 0xff
    block[total - 2] = (bits >>> 8) & 0xff
    block[total - 1] = bits & 0xff

    H[0] = 0x6a09e667; H[1] = 0xbb67ae85; H[2] = 0x3c6ef372; H[3] = 0xa54ff53a
    H[4] = 0x510e527f; H[5] = 0x9b05688c; H[6] = 0x1f83d9ab; H[7] = 0x5be0cd19

    for (let offset = 0; offset < total; offset += 64) {
        for (let i = 0; i < 16; i++) {
            const j = offset + i * 4
            W[i] = (block[j] << 24) | (block[j + 1] << 16) | (block[j + 2] << 8) | block[j + 3]
        }

        for (let i = 16; i < 64; i++) {
            const a = W[i - 15]
            const b = W[i - 2]
            const s0 = ((a >>> 7) | (a << 25)) ^ ((a >>> 18) | (a << 14)) ^ (a >>> 3)
            const s1 = ((b >>> 17) | (b << 15)) ^ ((b >>> 19) | (b << 13)) ^ (b >>> 10)
            W[i] = (W[i - 16] + s0 + W[i - 7] + s1) | 0
        }

        let a = H[0], b = H[1], c = H[2], d = H[3], e = H[4], f = H[5], g = H[6], h = H[7]

        for (let i = 0; i < 64; i++) {
            const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7))
            const ch = (e & f) ^ (~e & g)
            const t1 = (h + S1 + ch + K[i] + W[i]) | 0
            const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10))
            const maj = (a & b) ^ (a & c) ^ (b & c)
            const t2 = (S0 + maj) | 0

            h = g; g = f; f = e; e = (d + t1) | 0
            d = c; c = b; b = a; a = (t1 + t2) | 0
        }

        H[0] = (H[0] + a) | 0; H[1] = (H[1] + b) | 0; H[2] = (H[2] + c) | 0; H[3] = (H[3] + d) | 0
        H[4] = (H[4] + e) | 0; H[5] = (H[5] + f) | 0; H[6] = (H[6] + g) | 0; H[7] = (H[7] + h) | 0
    }

    out.set(H)
}

// Для проверки реализации из консоли: sha256Hex('abc') должен дать ba7816bf...
export function sha256Hex(text: string): string {
    const bytes = new TextEncoder().encode(text)
    const out = new Uint32Array(8)

    sha256(bytes, bytes.length, out)

    return Array.from(out, (word) => (word >>> 0).toString(16).padStart(8, '0')).join('')
}

// ---------- Задача (proof of work) ----------

function targetToWords(target: string): Uint32Array {
    const hex = target.trim().toLowerCase().padStart(64, '0').slice(-64)
    const words = new Uint32Array(8)

    for (let i = 0; i < 8; i++) words[i] = Number.parseInt(hex.slice(i * 8, i * 8 + 8), 16) >>> 0

    return words
}

// Хеш не больше цели: сравниваем 32-битные слова слева направо, как числа.
function fitsTarget(hash: Uint32Array, target: Uint32Array): boolean {
    for (let i = 0; i < 8; i++) {
        const h = hash[i] >>> 0
        const t = target[i]

        if (h < t) return true
        if (h > t) return false
    }

    return true
}

// Отдаём управление браузеру между порциями, чтобы окно не замирало.
const yieldToBrowser = (): Promise<void> => new Promise((resolve) => window.setTimeout(resolve, 0))

export async function solveChallenge(
    prefix: string,
    target: string,
    onProgress?: (attempts: number) => void,
    signal?: AbortSignal,
): Promise<string> {
    const encoder = new TextEncoder()
    const prefixBytes = encoder.encode(prefix)
    const message = new Uint8Array(prefixBytes.length + 20)
    const targetWords = targetToWords(target)
    const hash = new Uint32Array(8)

    message.set(prefixBytes)

    let nonce = 0
    let lastReport = performance.now()
    const deadline = performance.now() + SOLVE_TIMEOUT_MS

    for (;;) {
        const sliceEnd = performance.now() + 40

        // Порция примерно на 40 мс, потом пауза для интерфейса.
        while (performance.now() < sliceEnd) {
            for (let n = 0; n < 2000; n++, nonce++) {
                // nonce дописываем в виде десятичной строки сразу после prefix.
                const digits = String(nonce)
                let length = prefixBytes.length

                for (let i = 0; i < digits.length; i++) message[length++] = digits.charCodeAt(i)

                sha256(message, length, hash)

                if (fitsTarget(hash, targetWords)) return String(nonce)
            }
        }

        if (signal?.aborted) throw new PublishError(t('Публикация отменена.'), 'rejected')

        if (performance.now() > deadline) {
            throw new PublishError(t('Задача LRCLIB не решилась за {minutes} мин. Попробуй позже.', { minutes: Math.round(SOLVE_TIMEOUT_MS / 60000) }), 'server')
        }

        if (onProgress && performance.now() - lastReport > 250) {
            lastReport = performance.now()
            onProgress(nonce)
        }

        await yieldToBrowser()
    }
}

// ---------- Запросы ----------

interface RequestOptions {
    // Полный адрес, если он не складывается из LRCLIB_API и path.
    url?: string
    // Запрос идёт на наш прокси, а не прямо в LRCLIB: текст ошибки другой.
    proxy?: boolean
    // Отмена пользователем.
    signal?: AbortSignal
}

// Таймаут запроса плюс отмена пользователем. AbortSignal.any есть не везде: без него остаётся только таймаут.
function requestSignal(signal?: AbortSignal): AbortSignal {
    const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    const any = (AbortSignal as unknown as { any?: (signals: AbortSignal[]) => AbortSignal }).any

    return signal && typeof any === 'function' ? any.call(AbortSignal, [timeout, signal]) : timeout
}

async function request(path: string, init: RequestInit, options: RequestOptions = {}): Promise<Response> {
    const url = options.url ?? `${LRCLIB_API}${path}`

    try {
        return await nativeFetch(url, {
            credentials: 'omit',
            signal: requestSignal(options.signal),
            ...init,
        })
    } catch (error) {
        if (options.signal?.aborted) throw new PublishError(t('Публикация отменена.'), 'rejected')

        dwarn('[HokenSync PUBLISH] Нет связи:', url, error)

        throw new PublishError(
            options.proxy ? t('Сервер публикации HokenSync не отвечает. Попробуй позже.') : t('Нет связи с LRCLIB. Проверь интернет или включи VPN.'),
            'network',
        )
    }
}

async function readError(response: Response): Promise<string> {
    try {
        const data = (await response.json()) as { message?: unknown; name?: unknown }

        return typeof data?.message === 'string' ? data.message : typeof data?.name === 'string' ? data.name : ''
    } catch {
        return ''
    }
}

// Есть ли у песни в LRCLIB синхронизированный текст. null — проверить не удалось.
export async function hasLrclibSyncedLyrics(input: Pick<PublishInput, 'title' | 'artist' | 'album' | 'duration'>): Promise<boolean | null> {
    const url = new URLSearchParams({
        track_name: input.title,
        artist_name: input.artist,
        album_name: input.album,
        duration: String(Math.round(input.duration)),
    })

    try {
        const response = await request(`/get?${url.toString()}`, { method: 'GET' })

        if (response.status === 404) return false
        if (!response.ok) return null

        const data = (await response.json()) as { syncedLyrics?: unknown }

        return typeof data?.syncedLyrics === 'string' && data.syncedLyrics.trim().length > 0
    } catch {
        return null
    }
}

export async function publishToLrclib(
    input: PublishInput,
    onProgress?: (progress: PublishProgress) => void,
    signal?: AbortSignal,
): Promise<void> {
    const syncedLyrics = toSyncedLyrics(input.lrc)
    const plainLyrics = toPlainLyrics(input.lrc)

    if (!syncedLyrics.trim() || !plainLyrics.trim()) {
        throw new PublishError(t('В тексте нет строк с таймкодами.'), 'rejected')
    }

    // 1. Задача.
    onProgress?.({ stage: 'challenge' })

    const challengeResponse = await request('/request-challenge', { method: 'POST' }, { signal })

    if (challengeResponse.status === 429) throw new PublishError(t('LRCLIB ограничил запросы. Попробуй чуть позже.'), 'limit')
    if (!challengeResponse.ok) throw new PublishError(t('LRCLIB не выдал задачу (ошибка {status}).', { status: challengeResponse.status }), 'server')

    const challenge = (await challengeResponse.json()) as { prefix?: unknown; target?: unknown }

    if (typeof challenge?.prefix !== 'string' || typeof challenge?.target !== 'string') {
        throw new PublishError(t('LRCLIB прислал непонятный ответ на запрос задачи.'), 'server')
    }

    // 2. Решение.
    onProgress?.({ stage: 'solving', attempts: 0 })

    const startedAt = performance.now()
    const nonce = await solveChallenge(challenge.prefix, challenge.target, (attempts) => onProgress?.({ stage: 'solving', attempts }), signal)

    dlog('[HokenSync PUBLISH] Задача решена:', nonce, Math.round(performance.now() - startedAt) + ' ms')

    // 3. Публикация.
    onProgress?.({ stage: 'sending' })

    // Слова: тот же текст, но в формате Lyricsfile. Если слова ни к одной строке не подключились, уходит обычный LRC.
    const lyricsfile = input.words?.length
        ? buildLyricsfile({ title: input.title, artist: input.artist, album: input.album, duration: input.duration, synced: syncedLyrics, plain: plainLyrics, words: input.words })
        : null

    const payload = {
        trackName: input.title,
        artistName: input.artist,
        albumName: input.album,
        duration: Math.round(input.duration),
        plainLyrics,
        syncedLyrics,
        ...(lyricsfile ? { lyricsfile: lyricsfile.yaml } : {}),
    }

    const viaProxy = Boolean(PUBLISH_PROXY_URL)

    // Для отладки: что именно уходит в LRCLIB (сам текст не пишем, только размер).
    dlog('[HokenSync PUBLISH] Отправка:', {
        ...payload,
        plainLyrics: `${plainLyrics.split('\n').length} строк, ${plainLyrics.length} симв.`,
        syncedLyrics: `${syncedLyrics.split('\n').length} строк, ${syncedLyrics.length} симв.`,
        lyricsfile: lyricsfile ? `${lyricsfile.wordLines} из ${lyricsfile.textLines} строк со словами, ${lyricsfile.yaml.length} симв.` : 'нет',
        viaProxy,
    })

    const response = await request(
        '/publish',
        {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'X-Publish-Token': `${challenge.prefix}:${nonce}`,
            },
            body: JSON.stringify(payload),
        },
        // Отмену на этапе отправки не принимаем: сервер уже может принять текст (кнопка «Отмена» к этому моменту убрана).
        { url: viaProxy ? `${PUBLISH_PROXY_URL}${PUBLISH_PROXY_PATH}` : undefined, proxy: viaProxy },
    ).catch((error: unknown) => {
        // Задачу мы только что получили, значит связь есть. Отправку обрывает CORS: LRCLIB не разрешает
        // заголовок X-Publish-Token в запросах из браузера, а сеть PulseSync работает как браузер. Интернет и VPN тут ни при чём.
        if (error instanceof PublishError && error.kind === 'network' && !PUBLISH_PROXY_URL) {
            throw new PublishError(t('LRCLIB не принимает публикацию из Яндекс Музыки: сервер блокирует такие запросы (CORS).'), 'blocked')
        }

        throw error
    })

    // LRCLIB отвечает на успешную публикацию кодом 201. Любой другой успешный код (например, 200 от прокси, который
    // ничего не передал дальше) считаем неудачей, чтобы не показывать «опубликовано», когда текст не дошёл.
    if (response.status === 201) {
        dlog('[HokenSync PUBLISH] LRCLIB принял текст (201). Тело ответа:', JSON.stringify((await response.text().catch(() => '')).slice(0, 300)), 'content-type:', response.headers.get('content-type'))
        return
    }

    if (response.ok) {
        dwarn('[HokenSync PUBLISH] Ответ не 201, текст мог не дойти до LRCLIB:', response.status, await readError(response))
        throw new PublishError(t('LRCLIB отклонил текст (ошибка {status}).', { status: response.status }), 'rejected')
    }

    const message = await readError(response)

    dwarn('[HokenSync PUBLISH] LRCLIB отклонил публикацию:', response.status, message)

    // Эти коды отдаёт наш прокси (tools/lrclib-proxy-worker.js): выключен, такой текст уже отправляли, слишком большой, лимиты.
    if (response.status === 503) throw new PublishError(t('Публикация временно отключена. Попробуй позже.'), 'server')
    if (response.status === 409) throw new PublishError(t('Такой текст уже отправляли сегодня.'), 'rejected')
    if (response.status === 413) throw new PublishError(t('Текст слишком большой для публикации.'), 'rejected')
    if (response.status === 429) throw new PublishError(viaProxy && message ? message : t('LRCLIB ограничил запросы. Попробуй чуть позже.'), 'limit')
    if (response.status >= 500) throw new PublishError(t('Сервер LRCLIB недоступен (ошибка {status}).', { status: response.status }), 'server')
    if (viaProxy && message && (response.status === 400 || response.status === 415)) throw new PublishError(message, 'rejected')

    throw new PublishError(message ? t('LRCLIB отклонил текст: {message}', { message }) : t('LRCLIB отклонил текст (ошибка {status}).', { status: response.status }), 'rejected')
}
