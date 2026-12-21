import { test } from 'node:test'
import assert from 'node:assert/strict'

import { buildChangeBody, extractToken } from '../src/playlist-api.ts'
import { artistImage, createPlaylistOrder, createStreamPlan, extractArtists, parseTrackIds, shuffled } from '../src/artist-stream-plan.ts'

// Детерминированный «случайный» источник для проверок.
function seeded(seed: number): () => number {
    let state = seed

    return () => {
        state = (state * 1664525 + 1013904223) % 4294967296

        return state / 4294967296
    }
}

const lists = [
    { artistId: 'A', ids: ['a1', 'a2', 'a3', 'a4', 'a5', 'a6'] },
    { artistId: 'B', ids: ['b1', 'b2', 'b3'] },
]

const owner = (id: string): string => id[0]!

test('по очереди: исполнители идут строго друг за другом, пока у обоих есть песни и после (список короткого начинается заново)', () => {
    const plan = createStreamPlan(lists, 'alternate', seeded(1))
    const taken = Array.from({ length: 12 }, () => plan.next()!)

    assert.deepEqual(taken.map(owner), ['a', 'b', 'a', 'b', 'a', 'b', 'a', 'b', 'a', 'b', 'a', 'b'])
    // Первые три песни Б — все три разные, пока список не кончился.
    assert.equal(new Set([taken[1], taken[3], taken[5]]).size, 3)
})

test('по очереди: песня, которая есть у обоих исполнителей, играет один раз за круг', () => {
    const shared = [
        { artistId: 'A', ids: ['x', 'a1'] },
        { artistId: 'B', ids: ['x', 'b1'] },
    ]
    const plan = createStreamPlan(shared, 'alternate', seeded(2))
    const taken = [plan.next(), plan.next(), plan.next(), plan.next()]

    assert.equal(taken.filter((id) => id === 'x').length <= 2, true)
    assert.deepEqual(new Set(taken.slice(0, 2)).size, 2)
})

test('вперемешку: за полный круг проходят все песни ровно по одному разу', () => {
    const plan = createStreamPlan(lists, 'mix', seeded(3))
    const round = Array.from({ length: 9 }, () => plan.next()!)

    assert.deepEqual([...round].sort(), ['a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'b1', 'b2', 'b3'])
})

test('вперемешку: поток не кончается, и одна и та же песня не идёт два раза подряд на стыке кругов', () => {
    const plan = createStreamPlan(lists, 'mix', seeded(4))
    const taken = Array.from({ length: 60 }, () => plan.next()!)

    for (let index = 1; index < taken.length; index += 1) assert.notEqual(taken[index], taken[index - 1])
})

test('пустые списки: играть нечего', () => {
    assert.equal(createStreamPlan([{ artistId: 'A', ids: [] }], 'alternate').next(), null)
    assert.equal(createStreamPlan([], 'mix').next(), null)
})

test('перемешивание сохраняет состав', () => {
    assert.deepEqual([...shuffled([1, 2, 3, 4, 5], seeded(5))].sort(), [1, 2, 3, 4, 5])
})

test('разбор id треков: массив строк, чисел и объектов', () => {
    assert.deepEqual(parseTrackIds(['1', 2, { id: 3 }, null, '']), ['1', '2', '3'])
    assert.deepEqual(parseTrackIds({ trackIds: ['7', '8'] }), ['7', '8'])
    assert.deepEqual(parseTrackIds(null), [])
})

test('разбор поиска: исполнители из разных форм ответа', () => {
    const response = {
        results: [
            { type: 'artist', artist: { id: 1, name: 'Луна' } },
            { type: 'track', track: { id: '9', title: 'x', artists: [{ id: 5, name: 'Не из поиска' }] } },
            { type: 'artist', id: 2, name: 'ЛСП' },
        ],
        artists: { items: [{ id: 3, name: 'Макс Корж' }] },
    }

    const names = extractArtists(response).map((artist) => artist.name)

    assert.ok(names.includes('Луна'))
    assert.ok(names.includes('ЛСП'))
    assert.ok(names.includes('Макс Корж'))
    assert.equal(new Set(names).size, names.length)
    assert.deepEqual(extractArtists('мусор'), [])
})

test('после перезапуска уже игравшие песни пропускаются в первом круге', () => {
    const exclude = new Set(['a1', 'a2', 'b1'])
    const plan = createStreamPlan(lists, 'mix', seeded(7), exclude)
    const firstRound = Array.from({ length: 6 }, () => plan.next()!)

    assert.deepEqual([...firstRound].sort(), ['a3', 'a4', 'a5', 'a6', 'b2', 'b3'])
    // Дальше список перемешивается заново уже со всеми песнями.
    const next = Array.from({ length: 9 }, () => plan.next()!)

    assert.equal(new Set(next).size, 9)
})

test('аватарки исполнителей: поля Яндекса, размер вместо %%, только https', () => {
    assert.equal(artistImage({ cover: { uri: 'avatars.yandex.net/get-music-content/1/abc/%%' } }), 'https://avatars.yandex.net/get-music-content/1/abc/100x100')
    assert.equal(artistImage({ ogImage: '//avatars.yandex.net/get-music-content/2/def/%%' }), 'https://avatars.yandex.net/get-music-content/2/def/100x100')
    assert.equal(artistImage({ image: { url: 'https://example.com/a.jpg' } }), 'https://example.com/a.jpg')
    assert.equal(artistImage({ cover: { uri: 'javascript:alert(1)' } }), undefined)
    assert.equal(artistImage({ coverUri: 'data:image/png;base64,AAAA' }), undefined)
    assert.equal(artistImage({ name: 'Без картинки' }), undefined)
    assert.equal(artistImage(null), undefined)

    const found = extractArtists({ artists: { items: [{ id: 1, name: 'Первый', cover: { uri: 'avatars.yandex.net/x/%%' } }, { id: 2, name: 'Второй' }] } })

    assert.deepEqual(found, [
        { id: '1', name: 'Первый', image: 'https://avatars.yandex.net/x/100x100' },
        { id: '2', name: 'Второй' },
    ])
})

test('плейлист: по очереди — песни исполнителей по кругу, каждая один раз, совместная песня у первого', () => {
    const shared = [
        { artistId: 'A', ids: ['a1', 'a2', 'x'] },
        { artistId: 'B', ids: ['x', 'b1', 'b2', 'b3', 'b4'] },
    ]
    const order = createPlaylistOrder(shared, 'alternate', seeded(3))

    assert.equal(order.length, 7)
    assert.equal(new Set(order).size, 7)
    assert.deepEqual(order.slice(0, 6).map((id) => (id === 'x' || id[0] === 'a' ? 'a' : 'b')), ['a', 'b', 'a', 'b', 'a', 'b'])
})

test('плейлист: вперемешку — все песни один раз; пустой список даёт пустой плейлист', () => {
    const order = createPlaylistOrder(lists, 'mix', seeded(4))

    assert.deepEqual([...order].sort(), ['a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'b1', 'b2', 'b3'])
    assert.deepEqual(createPlaylistOrder([], 'alternate'), [])
})

test('плейлист: тело запроса change-relative как у приложения Яндекс Музыки', () => {
    const body = new URLSearchParams(buildChangeBody([{ id: '52109056', albumId: '7315566' }, { id: '5' }], 3, 22))

    assert.equal(body.get('revision'), '22')
    assert.deepEqual(JSON.parse(body.get('diff')!), [{ op: 'insert', at: 3, tracks: [{ id: '52109056', albumId: 7315566 }, { id: '5' }] }])
})

test('токен: достаётся из заголовка, из целого запроса и из голого значения', () => {
    const token = 'y0__abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG'

    assert.equal(extractToken(`authorization: OAuth ${token}`), token)
    assert.equal(extractToken(`fetch("x", {"headers": {"authorization": "OAuth ${token}", "accept": "*/*"}})`), token)
    assert.equal(extractToken(`  ${token}\n`), token)
    assert.equal(extractToken('просто текст из буфера'), null)
})
