import { test } from 'node:test'
import assert from 'node:assert/strict'

import { buildLyricsfile, checkPublishTiming, parseSyncedLines } from '../src/lyricsfile-export.ts'
import { parseLyricsfileWords } from '../src/lyricsfile.ts'

const synced = '[00:10.00] один два\n[00:14.00] \n[00:20.00] три'
const plain = 'один два\nтри'
const words = [
    {
        text: 'один два',
        start: 10,
        end: 13,
        words: [
            { text: 'один ', start: 10, end: 11.5 },
            { text: 'два', start: 11.5, end: 13 },
        ],
    },
]

test('Lyricsfile собирается и читается нашим разборщиком обратно', () => {
    const result = buildLyricsfile({ title: 'Песня "кавычки"', artist: 'Исп', album: 'Альбом', duration: 30, synced, plain, words })

    assert.ok(result)
    assert.equal(result.wordLines, 1)
    assert.equal(result.textLines, 2)
    assert.match(result.yaml, /^version: "1.0"/)
    assert.match(result.yaml, /duration_ms: 30000/)
    assert.match(result.yaml, /title: "Песня \\"кавычки\\""/)

    const back = parseLyricsfileWords(result.yaml)

    assert.equal(back.length, 1)
    assert.equal(back[0].words.length, 2)
    assert.equal(Math.round(back[0].words[1].start * 1000), 11500)
})

test('строка без слов и проигрыш идут без words, конец строки не заходит за следующую', () => {
    const result = buildLyricsfile({ title: 'a', artist: 'b', album: 'c', duration: 30, synced, plain, words })

    assert.ok(result)
    // у «три» нет слов; последняя строка кончается концом песни
    assert.match(result.yaml, /- text: "три"\n  start_ms: 20000\n  end_ms: 30000\n/)
    // проигрыш (пустой текст) есть и кончается началом следующей строки
    assert.match(result.yaml, /- text: ""\n  start_ms: 14000\n  end_ms: 20000\n/)
})

test('слова, у которых времена идут назад, не публикуются; без слов вообще: null', () => {
    const bad = [{ ...words[0], words: [{ text: 'один ', start: 12, end: 12.5 }, { text: 'два', start: 11, end: 13 }] }]

    assert.equal(buildLyricsfile({ title: 'a', artist: 'b', album: 'c', duration: 30, synced, plain, words: bad }), null)
    assert.equal(buildLyricsfile({ title: 'a', artist: 'b', album: 'c', duration: 30, synced, plain, words: [] }), null)
})

test('проверка таймкодов находит порядок, конец песни и близкие строки', () => {
    assert.equal(checkPublishTiming('[00:10.00] a\n[00:09.00] b', 100).unordered, 1)
    assert.equal(checkPublishTiming('[00:10.00] a\n[02:00.00] b', 100).beyondEnd, 1)
    assert.equal(checkPublishTiming('[00:10.00] a\n[00:10.10] b', 100).tooClose, 1)
    assert.equal(checkPublishTiming('[00:10.00] a\n[00:10.00] b', 100).sameTime, 1)
    assert.equal(checkPublishTiming('[00:10.00] a\n[02:10.00] b', 200).longGap, 1)

    const ok = checkPublishTiming('[00:10.00] a\n[00:20.00] b', 100)

    assert.deepEqual(ok, { unordered: 0, beyondEnd: 0, tooClose: 0, longGap: 0, sameTime: 0 })
    assert.equal(parseSyncedLines('[00:01.50] x').at(0)?.start, 1.5)
})
