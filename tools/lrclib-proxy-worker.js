// Прокси для публикации в LRCLIB (Cloudflare Worker). Нужен, потому что LRCLIB не разрешает заголовок
// X-Publish-Token в запросах из браузера (CORS). Принимает POST от HokenSync, проверяет запрос и передаёт его в LRCLIB.
//
// Развёртывание: Cloudflare Dashboard → Workers & Pages → Create → Hello World → вставить этот код → Deploy.
// Адрес воркера (https://имя.аккаунт.workers.dev) записать в PUBLISH_PROXY_URL (src/lrclib-publish.ts)
// и в allowedUrls (addon.config.mjs).
//
// Переменные (Dashboard → Worker → Settings → Variables and Secrets), все необязательны:
//   DISABLED=1          выключить публикацию целиком (ответ 503);
//   MIN_ZERO_BITS=8     сколько нулевых бит требовать в начале SHA-256 от prefix+nonce;
//   LIMIT_IP_HOUR=5     публикаций с одного адреса в час;
//   LIMIT_IP_DAY=20     публикаций с одного адреса в сутки;
//   LIMIT_GLOBAL_DAY=300  публикаций через воркер в сутки.
//
// Общий лимит (LIMIT_GLOBAL_DAY) растёт только после успешного ответа LRCLIB: запросы с поддельным токеном его не расходуют.
// Лимиты по адресу считаются до отправки в LRCLIB, они защищают сам LRCLIB от повторов с одного адреса.
//
// Счётчики: Dashboard → Worker → Settings → Bindings → KV namespace, имя переменной RL.
// Без KV счётчики живут в памяти воркера: сбрасываются при перезапуске и считаются отдельно в каждом
// дата-центре, то есть держат только быстрые повторы. С KV лимиты общие (на бесплатном тарифе
// 1000 записей в сутки; на одну публикацию уходит до 4 записей).

const LRCLIB_PUBLISH_URL = 'https://lrclib.net/api/publish'
const USER_AGENT = 'HokenSync-proxy (https://github.com/flocsyc/HokenSync)'
const UPSTREAM_TIMEOUT_MS = 15000
const MAX_BODY_BYTES = 256 * 1024
const MAX_LINES = 3000
// Lyricsfile (слова): YAML не больше этого размера и с обязательными блоками version / metadata / lines.
const MAX_LYRICSFILE_CHARS = 200000
// Токен: «prefix:nonce». Состав prefix у LRCLIB заранее не известен, поэтому проверяем только форму: без пробелов и двоеточий,
// разумной длины; nonce — число.
const TOKEN_RE = /^[^\s:]{1,256}:\d{1,20}$/
const TIME_TAG_RE = /^\[\d{1,3}:\d{2}(\.\d{1,6})?\]/

const CORS = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, X-Publish-Token',
    'Access-Control-Max-Age': '86400',
}

const encoder = new TextEncoder()

function json(status, message) {
    return new Response(JSON.stringify({ message }), {
        status,
        headers: { ...CORS, 'Content-Type': 'application/json; charset=utf-8' },
    })
}

function num(value, fallback) {
    const parsed = Number(value)
    return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : fallback
}

// Последний октет IPv4 (или хвост IPv6) в журнал не пишем.
function maskIp(ip) {
    return ip.includes(':') ? ip.split(':').slice(0, 3).join(':') + ':…' : ip.replace(/\.\d+$/, '.x')
}

async function digest(text) {
    return new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(text)))
}

async function sha256Hex(text) {
    return Array.from(await digest(text), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

// Сколько нулевых бит в начале хеша: дешёвая проверка того, что задача LRCLIB действительно решалась.
async function leadingZeroBits(text) {
    const bytes = await digest(text)
    let bits = 0

    for (const byte of bytes) {
        if (byte === 0) {
            bits += 8
            continue
        }

        bits += Math.clz32(byte) - 24
        break
    }

    return bits
}

// Счётчики в памяти: запасной вариант, когда KV не подключён.
const memory = new Map()

function memoryHit(key, limit, ttlSeconds) {
    const now = Date.now()

    if (memory.size > 5000) {
        for (const [name, slot] of memory) if (slot.resetAt <= now) memory.delete(name)
    }

    const slot = memory.get(key)

    if (!slot || slot.resetAt <= now) {
        memory.set(key, { count: 1, resetAt: now + ttlSeconds * 1000 })
        return true
    }

    if (slot.count >= limit) return false

    slot.count += 1
    return true
}

// true — лимит не превышен (и счётчик увеличен).
async function hit(env, key, limit, ttlSeconds) {
    const kv = env && env.RL

    if (!kv) return memoryHit(key, limit, ttlSeconds)

    try {
        const count = Number((await kv.get(key)) ?? '0') || 0

        if (count >= limit) return false

        await kv.put(key, String(count + 1), { expirationTtl: Math.max(60, ttlSeconds) })
        return true
    } catch (error) {
        console.log('[proxy] KV недоступен:', String(error))
        return memoryHit(key, limit, ttlSeconds)
    }
}

// Сколько уже набрано по счётчику (без увеличения).
async function count(env, key) {
    const kv = env && env.RL

    if (!kv) {
        const slot = memory.get(key)

        return slot && slot.resetAt > Date.now() ? slot.count : 0
    }

    try {
        return Number((await kv.get(key)) ?? '0') || 0
    } catch (error) {
        console.log('[proxy] KV недоступен:', String(error))

        const slot = memory.get(key)

        return slot && slot.resetAt > Date.now() ? slot.count : 0
    }
}

// Увеличивает счётчик на единицу (после успешной публикации).
async function bump(env, key, ttlSeconds) {
    const kv = env && env.RL

    if (kv) {
        try {
            const current = Number((await kv.get(key)) ?? '0') || 0

            await kv.put(key, String(current + 1), { expirationTtl: Math.max(60, ttlSeconds) })

            return
        } catch (error) {
            console.log('[proxy] KV недоступен:', String(error))
        }
    }

    const now = Date.now()
    const slot = memory.get(key)

    if (!slot || slot.resetAt <= now) memory.set(key, { count: 1, resetAt: now + ttlSeconds * 1000 })
    else slot.count += 1
}

async function wasPublished(env, key) {
    const kv = env && env.RL

    if (!kv) return memory.get(key) !== undefined && memory.get(key).resetAt > Date.now()

    try {
        return (await kv.get(key)) !== null
    } catch {
        return false
    }
}

async function markPublished(env, key) {
    const kv = env && env.RL

    if (!kv) {
        memory.set(key, { count: 1, resetAt: Date.now() + 86400 * 1000 })
        return
    }

    try {
        await kv.put(key, '1', { expirationTtl: 86400 })
    } catch {
        // Пометка о дубликате не критична: пропускаем.
    }
}

// Пересобираем данные заново: в LRCLIB уходит только то, что мы проверили.
function buildPayload(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null

    const text = (value, max) =>
        typeof value === 'string' && value.trim().length > 0 && value.length <= max ? value.trim() : null

    const trackName = text(raw.trackName, 300)
    const artistName = text(raw.artistName, 300)
    const albumName = text(raw.albumName, 300)
    const duration = Number(raw.duration)

    if (!trackName || !artistName || !albumName) return null
    if (!Number.isFinite(duration) || duration <= 0 || duration > 7200) return null
    if (typeof raw.plainLyrics !== 'string' || typeof raw.syncedLyrics !== 'string') return null
    if (!raw.plainLyrics.trim() || !raw.syncedLyrics.trim()) return null

    const lines = raw.syncedLyrics.split('\n')

    if (lines.length > MAX_LINES) return null
    // Каждая непустая строка синхронизированного текста обязана начинаться с таймкода.
    if (!lines.every((line) => line.trim() === '' || TIME_TAG_RE.test(line))) return null
    if (raw.plainLyrics.split('\n').length > MAX_LINES) return null

    // Слова (необязательно): Lyricsfile. Проверяем форму и размер; содержимое строк LRCLIB разбирает сам.
    let lyricsfile = null

    if (raw.lyricsfile !== undefined && raw.lyricsfile !== null) {
        if (typeof raw.lyricsfile !== 'string' || raw.lyricsfile.length > MAX_LYRICSFILE_CHARS) return null
        if (!/^version:\s*['"]?1\.0['"]?\s*$/m.test(raw.lyricsfile) || !/^metadata:\s*$/m.test(raw.lyricsfile) || !/^lines:\s*$/m.test(raw.lyricsfile)) return null
        // Число строк с началом не больше лимита, а значения start_ms/end_ms только числа.
        if ((raw.lyricsfile.match(/^\s*start_ms:/gm) ?? []).length > MAX_LINES * 40) return null
        for (const match of raw.lyricsfile.matchAll(/^\s*(?:start_ms|end_ms):(.*)$/gm)) {
            if (!/^\s*\d{1,9}\s*$/.test(match[1])) return null
        }

        lyricsfile = raw.lyricsfile
    }

    return {
        trackName,
        artistName,
        albumName,
        duration: Math.round(duration),
        plainLyrics: raw.plainLyrics,
        syncedLyrics: raw.syncedLyrics,
        ...(lyricsfile ? { lyricsfile } : {}),
    }
}

async function readBody(request) {
    const declared = Number(request.headers.get('Content-Length') ?? '0')

    if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) return null

    const buffer = await request.arrayBuffer()

    if (buffer.byteLength > MAX_BODY_BYTES) return null

    return new TextDecoder().decode(buffer)
}

export default {
    async fetch(request, env) {
        if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS })

        const url = new URL(request.url)
        const ip = request.headers.get('CF-Connecting-IP') ?? '0.0.0.0'
        const deny = (status, message, reason) => {
            console.log(`[proxy] ${maskIp(ip)} отказ ${status} (${reason})`)
            return json(status, message)
        }

        if (request.method !== 'POST') return deny(405, 'Метод не поддерживается', 'method')
        if (url.pathname !== '/' && url.pathname !== '/publish') return deny(404, 'Не найдено', 'path')
        if (String(env && env.DISABLED) === '1') return deny(503, 'Публикация временно отключена', 'disabled')

        const contentType = (request.headers.get('Content-Type') ?? '').toLowerCase()

        if (!contentType.includes('application/json')) return deny(415, 'Нужен JSON', 'content-type')

        const token = request.headers.get('X-Publish-Token') ?? ''

        if (!TOKEN_RE.test(token)) return deny(400, 'Неверный X-Publish-Token', 'token-format')

        const minBits = num(env && env.MIN_ZERO_BITS, 8)
        const separator = token.indexOf(':')
        const bits = await leadingZeroBits(token.slice(0, separator) + token.slice(separator + 1))

        if (bits < minBits) return deny(400, 'Задача LRCLIB не решена', 'pow')

        const body = await readBody(request)

        if (body === null) return deny(413, 'Текст слишком большой', 'size')

        let parsed = null

        try {
            parsed = JSON.parse(body)
        } catch {
            return deny(400, 'Тело запроса не JSON', 'json')
        }

        const payload = buildPayload(parsed)

        if (!payload) return deny(400, 'Данные песни не подходят', 'payload')

        const dayKey = new Date().toISOString().slice(0, 10)
        const hourKey = new Date().toISOString().slice(0, 13)
        // Со словами это другой текст, чем тот же LRC без них: считается отдельно (без слов отпечаток прежний).
        const fingerprint = await sha256Hex(`${payload.artistName}\n${payload.trackName}\n${payload.syncedLyrics}${payload.lyricsfile ? `\n#words\n${payload.lyricsfile}` : ''}`)

        if (await wasPublished(env, `dup:${fingerprint}`)) {
            return deny(409, 'Этот текст уже отправлялся', 'duplicate')
        }

        // Общий лимит только проверяем: считаем его после ответа LRCLIB, чтобы запросы с чужим токеном его не выжигали.
        if ((await count(env, `g:${dayKey}`)) >= num(env && env.LIMIT_GLOBAL_DAY, 300)) {
            return deny(429, 'Сегодня через этот сервер опубликовано слишком много текстов', 'global-day')
        }

        if (!(await hit(env, `h:${ip}:${hourKey}`, num(env && env.LIMIT_IP_HOUR, 5), 3600))) {
            return deny(429, 'Слишком часто. Попробуй через час', 'ip-hour')
        }

        if (!(await hit(env, `d:${ip}:${dayKey}`, num(env && env.LIMIT_IP_DAY, 20), 86400))) {
            return deny(429, 'На сегодня хватит публикаций с этого адреса', 'ip-day')
        }

        let upstream = null

        try {
            upstream = await fetch(LRCLIB_PUBLISH_URL, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'X-Publish-Token': token,
                    'User-Agent': USER_AGENT,
                },
                body: JSON.stringify(payload),
                signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
            })
        } catch (error) {
            console.log(`[proxy] ${maskIp(ip)} LRCLIB не ответил: ${String(error)}`)
            return json(502, 'LRCLIB не ответил')
        }

        const answer = await upstream.text()

        console.log(
            `[proxy] ${maskIp(ip)} ${upstream.status} ${payload.artistName} — ${payload.trackName} (${body.length} Б)`,
        )

        if (upstream.ok) {
            await markPublished(env, `dup:${fingerprint}`)
            await bump(env, `g:${dayKey}`, 86400)
        }

        return new Response(answer, {
            status: upstream.status,
            headers: { ...CORS, 'Content-Type': upstream.headers.get('Content-Type') ?? 'application/json' },
        })
    },
}
