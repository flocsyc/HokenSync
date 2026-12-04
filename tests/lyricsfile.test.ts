import { test } from 'node:test'
import assert from 'node:assert/strict'

import { parseLyricsfileWords, toEnhancedLrc } from '../src/lyricsfile.ts'

// Фрагмент настоящего ответа LRCLIB (запись 8993661).
const SAMPLE = `version: '1.0'
metadata:
  title: Наше лето
  artist: Валентин Стрыкало
  duration_ms: 208000
lines:
- text: Тихо лужи покрывает лёд
  start_ms: 16360
  end_ms: 20123
  words:
  - text: 'Тихо '
    start_ms: 16360
  - text: 'лужи '
    start_ms: 16885
  - text: 'покрывает '
    start_ms: 17834
  - text: лёд
    start_ms: 19685
- text: Я знаю
  start_ms: 37077
  end_ms: 39741
  words:
  - text: 'Я '
    start_ms: 37077
  - text: знаю
    start_ms: 38460
plain: |-
  Тихо лужи покрывает лёд
  Я знаю`

test('читает строки и слова из Lyricsfile', () => {
    const lines = parseLyricsfileWords(SAMPLE)

    assert.equal(lines.length, 2)
    assert.equal(lines[0].text, 'Тихо лужи покрывает лёд')
    assert.equal(lines[0].start, 16.36)
    assert.equal(lines[0].end, 20.123)
    assert.deepEqual(
        lines[0].words.map((word) => word.text),
        ['Тихо ', 'лужи ', 'покрывает ', 'лёд'],
    )
})

test('конец слова — начало следующего, у последнего — конец строки', () => {
    const [first] = parseLyricsfileWords(SAMPLE)

    assert.equal(first.words[0].start, 16.36)
    assert.equal(first.words[0].end, 16.885)
    assert.equal(first.words[3].start, 19.685)
    assert.equal(first.words[3].end, 20.123)
})

test('блок plain после lines не читается как строки', () => {
    assert.equal(parseLyricsfileWords(SAMPLE).length, 2)
})

test('кавычки: одинарные с удвоенным апострофом и двойные', () => {
    const lines = parseLyricsfileWords(`lines:
- text: "Don't stop"
  start_ms: 1000
  end_ms: 3000
  words:
  - text: 'Don''t '
    start_ms: 1000
  - text: "stop"
    start_ms: 2000
`)

    assert.equal(lines[0].text, "Don't stop")
    assert.equal(lines[0].words[0].text, "Don't ")
    assert.equal(lines[0].words[1].text, 'stop')
})

test('без слов и без разметки возвращается пустой список', () => {
    assert.deepEqual(parseLyricsfileWords(''), [])
    assert.deepEqual(parseLyricsfileWords("lines:\n- text: Просто строка\n  start_ms: 1000\n  end_ms: 2000\n"), [])
})

test('Enhanced LRC: метки слов добавляются к совпавшим строкам, остальное не меняется', () => {
    const lines = parseLyricsfileWords(SAMPLE)
    const enhanced = toEnhancedLrc('[00:10.00]\n[00:16.36] Тихо лужи покрывает лёд\n[00:30.00] Строка без слов\n[00:37.08] Я знаю', lines)

    assert.equal(
        enhanced,
        '[00:10.00]\n[00:16.36] <00:16.36>Тихо <00:16.89>лужи <00:17.83>покрывает <00:19.68>лёд<00:20.12>\n[00:30.00] Строка без слов\n[00:37.08] <00:37.08>Я <00:38.46>знаю<00:39.74>',
    )
})
