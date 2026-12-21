import { test } from 'node:test'
import assert from 'node:assert/strict'

import { demoteUnverifiedCovers, scoreCandidate, toVariant } from '../src/lyrics-search.ts'

const track = { title: 'Наше лето', artist: 'Leo Cantare', duration: 211 }
const synced = '[00:10.00] строка'

function candidate(artistName: string, duration: number, trackName = 'Наше лето'): Parameters<typeof scoreCandidate>[1] {
    return { trackName, artistName, duration, syncedLyrics: synced }
}

// Кавер или перевыпуск той же песни: точное название и длительность в пределах 4 с принимаются даже при другом исполнителе.
test('кавер: то же название и близкая длительность принимаются', () => {
    assert.ok(scoreCandidate(track, candidate('Валентин Стрыкало', 208)) >= 130)
    assert.ok(scoreCandidate(track, candidate('Valentin Strykalo', 208.133)) >= 130)
})

test('чужая песня с тем же названием и другой длительностью отклоняется', () => {
    assert.equal(scoreCandidate(track, candidate('МакSим', 231)), Number.NEGATIVE_INFINITY)
    assert.equal(scoreCandidate(track, candidate('Dan Balan', 227)), Number.NEGATIVE_INFINITY)
    assert.equal(scoreCandidate(track, candidate('Кто-то', 205)), Number.NEGATIVE_INFINITY)
})

test('другое название с близкой длительностью отклоняется', () => {
    assert.equal(scoreCandidate(track, candidate('Валентин Стрыкало', 211, 'Совсем другая песня')), Number.NEGATIVE_INFINITY)
})

test('вариант с тем же исполнителем оценивается выше кавера', () => {
    const same = scoreCandidate(track, candidate('Leo Cantare', 211))
    const cover = scoreCandidate(track, candidate('Валентин Стрыкало', 208))

    assert.ok(same > cover)
})

// Автопоиск подставляет только «уверенные» варианты: кавер той же песни должен быть среди них.
test('кавер с близкой длительностью считается уверенным вариантом', () => {
    assert.equal(toVariant(track, candidate('Валентин Стрыкало', 208), 150, 'search-title').confident, true)
})

test('чужая песня с тем же названием и другой длительностью уверенной не считается', () => {
    assert.equal(toVariant(track, candidate('МакSим', 231), 100, 'search-title').confident, false)
    assert.equal(toVariant(track, candidate('Валентин Стрыкало', 208, 'Совсем другая песня'), 100, 'search-title').confident, false)
})

const lines = (words: string[]): string => words.map((word, index) => `[00:${String(10 + index * 4).padStart(2, '0')}.00] ${word} ${word} ${word} ${word}`).join('\n')
const lyricsA = lines(['солнце', 'небо', 'ветер', 'море', 'дорога', 'огонь', 'ночь', 'река', 'звезда', 'город'])
const lyricsB = lines(['любовь', 'тоска', 'зима', 'письмо', 'вокзал', 'метро', 'дождь', 'окно', 'часы', 'мост'])

function variantOf(artistName: string, duration: number, syncedLyrics: string): ReturnType<typeof toVariant> {
    return toVariant(track, { trackName: 'Наше лето', artistName, duration, syncedLyrics }, 150, 'search-title')
}

test('чужая песня с тем же названием и близкой длительностью не подставляется сама, если текст не совпал', () => {
    const own = variantOf('Leo Cantare', 211, lyricsA)
    const stranger = variantOf('Кто-то другой', 209, lyricsB)

    assert.equal(own.confident, true)
    assert.equal(stranger.confident, true)
    demoteUnverifiedCovers(track, [own, stranger])
    assert.equal(own.confident, true)
    assert.equal(stranger.confident, false)
})

test('кавер или перевыпуск с таким же текстом остаётся уверенным, если есть уверенный вариант с тем же исполнителем', () => {
    const own = variantOf('Leo Cantare', 211, lyricsA)
    const cover = variantOf('Другой исполнитель', 209, lyricsA)

    demoteUnverifiedCovers(track, [own, cover])
    assert.equal(cover.confident, true)
})

test('кавер без уверенного варианта с тем же исполнителем сам не подставляется', () => {
    const cover = variantOf('Другой исполнитель', 209, lyricsA)

    demoteUnverifiedCovers(track, [cover])
    assert.equal(cover.confident, false)
})

test('describeVariantTimes: времена строк записи без текста песни', async () => {
    const { describeVariantTimes } = await import('../src/lyrics-search.ts')
    const variant = {
        candidate: { id: 7, trackName: 'Песня', artistName: 'Исполнитель', duration: 200, syncedLyrics: '[00:11.72] раз\n[00:17.73] два\n[00:21.20] \n[00:24.02] три', hasWordSync: true },
        score: 100,
        method: 'search-title',
        synced: true,
        breaks: 1,
        confident: true,
    } as never
    const row = describeVariantTimes(variant, 201)

    assert.match(row, /№7 «Песня» — Исполнитель: запись 200 с \(трек 201 с\), строк с текстом 3, первые строки 11\.72 17\.73 24\.02, последняя 24\.02; слова: есть; уверенный: да/)
})

// Разметка слов для проверки: строки «a b» без настоящего текста песни.
function lyricsfileFor(lineStarts: number[], withWords: boolean[]): string {
    const rows = ['lines:']

    lineStarts.forEach((start, index) => {
        rows.push(`- text: слово${index} второе${index}`, `  start_ms: ${start * 1000}`, `  end_ms: ${(start + 2) * 1000}`)

        if (withWords[index]) rows.push('  words:', `  - text: 'слово${index} '`, `    start_ms: ${start * 1000}`, `  - text: второе${index}`, `    start_ms: ${(start + 1) * 1000}`)
    })

    return rows.join('\n')
}

test('wordCoverage и выбор записи: полная разметка слов выше частичной, поиск не останавливается на частичной', async () => {
    const { hasPartialWords, searchLyricsAll } = await import('../src/lyrics-search.ts')
    const starts = [10, 20, 30, 40]
    const synced = starts.map((start, index) => `[00:${start}.00] слово${index} второе${index}`).join('\n')
    const partial = toVariant(track, { trackName: 'Наше лето', artistName: 'Leo Cantare', duration: 211, syncedLyrics: synced, lyricsfile: lyricsfileFor(starts, [true, true, false, false]), hasWordSync: true }, 150, 'get')
    const full = toVariant(track, { trackName: 'Наше лето', artistName: 'Leo Cantare', duration: 211, syncedLyrics: synced, lyricsfile: lyricsfileFor(starts, [true, true, true, true]), hasWordSync: true }, 150, 'search-artist')
    const none = toVariant(track, { trackName: 'Наше лето', artistName: 'Leo Cantare', duration: 211, syncedLyrics: synced }, 150, 'search-artist')

    assert.equal(partial.wordCoverage, 0.5)
    assert.equal(full.wordCoverage, 1)
    assert.equal(none.wordCoverage, 0)
    assert.equal(hasPartialWords(partial), true)
    assert.equal(hasPartialWords(full), false)
    assert.equal(hasPartialWords(none), false)

    // Поиск: первый запрос (get) даёт частичную запись, второй (search) — полную; список отсортирован полной вперёд.
    const original = globalThis.fetch
    const requested: string[] = []
    const records = [
        { id: 1, trackName: 'Наше лето', artistName: 'Leo Cantare', duration: 211, syncedLyrics: synced, lyricsfile: lyricsfileFor(starts, [true, true, false, false]), hasWordSync: true },
        { id: 2, trackName: 'Наше лето', artistName: 'Leo Cantare', duration: 211, syncedLyrics: synced, lyricsfile: lyricsfileFor(starts, [true, true, true, true]), hasWordSync: true },
    ]

    globalThis.fetch = (async (input: unknown) => {
        const url = String(input)

        requested.push(url)

        return new Response(JSON.stringify(url.includes('/get?') ? records[0] : records), { status: 200, headers: { 'content-type': 'application/json' } })
    }) as typeof fetch

    try {
        const variants = await searchLyricsAll(track, true)

        assert.ok(requested.length >= 2, 'после частичной записи поиск продолжился')
        assert.equal(variants[0].candidate.id, 2)
        assert.equal(variants[0].wordCoverage, 1)
    } finally {
        globalThis.fetch = original
    }
})
