import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'

// Воркер — обычный JS-модуль (Cloudflare Worker): вызываем его fetch напрямую, LRCLIB подменяем заглушкой.
import worker from '../tools/lrclib-proxy-worker.js'

const URL_BASE = 'https://proxy.example/publish'

// Токен с нужным числом нулевых бит: перебираем nonce, как это делает аддон.
function solve(prefix: string, bits: number): string {
    for (let nonce = 0; ; nonce += 1) {
        const hash = createHash('sha256').update(`${prefix}${nonce}`).digest()
        let zero = 0

        for (const byte of hash) {
            if (byte === 0) {
                zero += 8
                continue
            }

            zero += Math.clz32(byte) - 24
            break
        }

        if (zero >= bits) return `${prefix}:${nonce}`
    }
}

const payload = (overrides: Record<string, unknown> = {}) => ({
    trackName: 'Песня',
    artistName: 'Исполнитель',
    albumName: 'Альбом',
    duration: 200,
    plainLyrics: 'строка один\nстрока два',
    syncedLyrics: '[00:10.00] строка один\n[00:14.00] строка два\n[00:18.00] ',
    ...overrides,
})

function post(body: unknown, headers: Record<string, string> = {}, init: RequestInit = {}): Request {
    return new Request(URL_BASE, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.7', ...headers },
        body: typeof body === 'string' ? body : JSON.stringify(body),
        ...init,
    })
}

async function status(request: Request, env: Record<string, unknown> = {}): Promise<number> {
    return (await worker.fetch(request, env)).status
}

test('воркер отказывает на лишнее: путь, метод, тип, токен, задача, размер, формат', async () => {
    const token = solve('prefix', 8)

    assert.equal(await status(new Request('https://proxy.example/other', { method: 'POST' })), 404)
    assert.equal(await status(new Request(URL_BASE, { method: 'GET' })), 405)
    assert.equal((await worker.fetch(new Request(URL_BASE, { method: 'OPTIONS' }), {})).status, 204)
    assert.equal(await status(post(payload(), { 'Content-Type': 'text/plain', 'X-Publish-Token': token })), 415)
    assert.equal(await status(post(payload(), {})), 400)
    assert.equal(await status(post(payload(), { 'X-Publish-Token': 'nocolon' })), 400)
    // Токен хорошей формы, но задача не решена (нулевых бит меньше 8 почти наверняка у nonce 1).
    assert.equal(await status(post(payload(), { 'X-Publish-Token': 'abc:1' }), { MIN_ZERO_BITS: 40 }), 400)
    assert.equal(await status(post(payload(), { 'X-Publish-Token': token }), { DISABLED: '1' }), 503)
    assert.equal(await status(post('не json', { 'X-Publish-Token': token })), 400)
    assert.equal(await status(post(payload({ duration: 0 }), { 'X-Publish-Token': token })), 400)
    assert.equal(await status(post(payload({ albumName: '' }), { 'X-Publish-Token': token })), 400)
    // Строка синхронизированного текста без таймкода.
    assert.equal(await status(post(payload({ syncedLyrics: '[00:10.00] ок\nбез таймкода' }), { 'X-Publish-Token': token })), 400)
    // Слишком большое тело.
    assert.equal(await status(post(payload({ plainLyrics: 'а'.repeat(300 * 1024) }), { 'X-Publish-Token': token })), 413)
})

test('воркер передаёт в LRCLIB только проверенные поля, повтор того же текста — 409, лимиты — 429', async () => {
    const original = globalThis.fetch
    const sent: Array<{ url: string; headers: Record<string, string>; body: Record<string, unknown> }> = []

    globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
        sent.push({ url: String(input), headers: Object.fromEntries(new Headers(init?.headers).entries()), body: JSON.parse(String(init?.body)) })

        return new Response('{}', { status: 201, headers: { 'Content-Type': 'application/json' } })
    }) as typeof fetch

    try {
        const token = solve('prefix2', 8)
        const env = { LIMIT_IP_HOUR: 2 }
        const first = payload({ trackName: 'Первая', extra: 'лишнее поле' })
        const response = await worker.fetch(post(first, { 'X-Publish-Token': token, 'CF-Connecting-IP': '198.51.100.1' }), env)

        assert.equal(response.status, 201)
        assert.equal(sent.length, 1)
        assert.equal(sent[0].url, 'https://lrclib.net/api/publish')
        assert.equal(sent[0].headers['x-publish-token'], token)
        assert.match(sent[0].headers['user-agent'], /HokenSync/)
        // Лишнее поле не ушло, остальные на месте.
        assert.equal('extra' in sent[0].body, false)
        assert.equal(sent[0].body.trackName, 'Первая')
        assert.equal(sent[0].body.duration, 200)

        // Тот же текст повторно: отказ, в LRCLIB ничего не ушло.
        assert.equal(await status(post(first, { 'X-Publish-Token': token, 'CF-Connecting-IP': '198.51.100.1' }), env), 409)
        assert.equal(sent.length, 1)

        // Лимит с адреса в час: после двух публикаций третья — 429.
        assert.equal(await status(post(payload({ trackName: 'Вторая' }), { 'X-Publish-Token': token, 'CF-Connecting-IP': '198.51.100.1' }), env), 201)
        assert.equal(await status(post(payload({ trackName: 'Третья' }), { 'X-Publish-Token': token, 'CF-Connecting-IP': '198.51.100.1' }), env), 429)
        // Другой адрес не пострадал.
        assert.equal(await status(post(payload({ trackName: 'Четвёртая' }), { 'X-Publish-Token': token, 'CF-Connecting-IP': '198.51.100.2' }), env), 201)
    } finally {
        globalThis.fetch = original
    }
})

test('воркер: LRCLIB не ответил — 502 с CORS-заголовками, а не страница Cloudflare', async () => {
    const original = globalThis.fetch

    globalThis.fetch = (async () => {
        throw new Error('сеть недоступна')
    }) as typeof fetch

    try {
        const token = solve('prefix3', 8)
        const response = await worker.fetch(post(payload({ trackName: 'Пятая' }), { 'X-Publish-Token': token, 'CF-Connecting-IP': '198.51.100.9' }), {})

        assert.equal(response.status, 502)
        assert.equal(response.headers.get('Access-Control-Allow-Origin'), '*')
    } finally {
        globalThis.fetch = original
    }
})

// Общий лимит воркера растёт только после успешного ответа LRCLIB: отклонённые запросы его не расходуют.
test('воркер: общий лимит считает только принятые LRCLIB публикации', async () => {
    const original = globalThis.fetch
    const store = new Map<string, string>()
    const kv = {
        get: async (key: string) => store.get(key) ?? null,
        put: async (key: string, value: string) => {
            store.set(key, value)
        },
    }
    const answers = [400, 201]
    let calls = 0

    globalThis.fetch = (async () => {
        calls += 1

        return new Response('{}', { status: answers.shift() ?? 201, headers: { 'Content-Type': 'application/json' } })
    }) as typeof fetch

    try {
        const token = solve('prefix4', 8)
        const env = { RL: kv, LIMIT_GLOBAL_DAY: 1 }
        const send = (name: string, ip: string) => status(post(payload({ trackName: name }), { 'X-Publish-Token': token, 'CF-Connecting-IP': ip }), env)

        // LRCLIB отклонил токен (400): общий счётчик не вырос.
        assert.equal(await send('Шестая', '192.0.2.1'), 400)
        // Следующая публикация проходит и занимает единственное место в сутках.
        assert.equal(await send('Седьмая', '192.0.2.2'), 201)
        // Дальше общий лимит исчерпан: ответ 429 без запроса в LRCLIB.
        assert.equal(await send('Восьмая', '192.0.2.3'), 429)
        assert.equal(calls, 2)
    } finally {
        globalThis.fetch = original
    }
})
