import { test } from 'node:test'
import assert from 'node:assert/strict'

import { isSameLyrics, lyricsOverlap } from '../src/lyrics-similarity.ts'
import { toVariant, verifyLooseCandidates } from '../src/lyrics-search.ts'

const SONG_A = `[00:10.00] Тихо лужи покрывает лёд
[00:14.00] Помнишь мы с тобою
[00:18.00] Целовались ночи напролёт
[00:22.00] Под шум прибоя
[00:26.00] Это лето не вернуть уже
[00:30.00] Но когда печаль в моей душе
[00:34.00] Яхта парус в этом мире только мы одни`

// Та же песня: чуть другие знаки и регистр, одна строка не совпадает, таймкодов нет.
const SONG_A_COVER = `Тихо, лужи покрывает лёд!
Помнишь мы с тобою
целовались ночи напролёт
Под шум прибоя
Это лето не вернуть уже
Совсем другая строчка припева
Яхта, парус, в этом мире только мы одни`

const SONG_B = `Совершенно другая песня с тем же названием
Здесь поётся про зиму и снег за окном
Никаких общих строк с первой песней нет
Только мелодия и свои собственные слова`

const track = { title: 'Наше лето', artist: 'Leo Cantare', duration: 211 }

function candidate(artistName: string, duration: number, lyrics: string, id: number): Parameters<typeof toVariant>[1] {
    return { id, trackName: 'Наше лето', artistName, duration, plainLyrics: lyrics, syncedLyrics: lyrics.includes('[00:') ? lyrics : null }
}

test('одна песня: строки совпадают несмотря на знаки, регистр и таймкоды', () => {
    assert.equal(isSameLyrics(SONG_A, SONG_A_COVER), true)
    assert.ok(lyricsOverlap(SONG_A, SONG_A_COVER).share > 0.7)
})

test('разные песни с одним названием не совпадают', () => {
    assert.equal(isSameLyrics(SONG_A, SONG_B), false)
})

test('слишком короткие строки и пустые тексты ничего не доказывают', () => {
    assert.equal(isSameLyrics('oh yeah\nla la', 'oh yeah\nla la'), false)
    assert.equal(isSameLyrics('', SONG_A), false)
})

test('есть уверенный вариант: берутся только результаты с совпавшими строками', () => {
    const strict = [toVariant(track, { ...candidate('Leo Cantare', 211, SONG_A, 1), syncedLyrics: SONG_A }, 215, 'get')]
    const pool = [candidate('Другой артист', 235, SONG_A_COVER, 2), candidate('МакSим', 231, SONG_B, 3)]
    const accepted = verifyLooseCandidates(strict, pool)

    assert.deepEqual(
        accepted.map((item) => item.id),
        [2],
    )
})

test('уверенных нет: остаётся самая большая группа похожих текстов', () => {
    const pool = [candidate('Артист 1', 230, SONG_A, 1), candidate('Артист 2', 232, SONG_A_COVER, 2), candidate('Артист 3', 231, SONG_B, 3)]
    const accepted = verifyLooseCandidates([], pool)

    assert.deepEqual(
        accepted.map((item) => item.id).sort(),
        [1, 2],
    )
})

test('ни одного похожего текста: ничего не добавляется', () => {
    const pool = [candidate('Артист 1', 230, SONG_A, 1), candidate('Артист 3', 231, SONG_B, 3)]

    assert.deepEqual(verifyLooseCandidates([], pool), [])
})
