import { test } from 'node:test'
import assert from 'node:assert/strict'

import { parseTtml, parseTtmlTime, ttmlToLyrics } from '../src/ttml.ts'

const WORD_TTML = `<?xml version="1.0" encoding="UTF-8"?>
<tt xmlns="http://www.w3.org/ns/ttml" xmlns:itunes="http://music.apple.com/lyric-ttml-internal" xmlns:ttm="http://www.w3.org/ns/ttml#metadata" itunes:timing="Word">
<body dur="3:30.000"><div begin="0:16.360" end="0:30.000">
<p begin="0:16.360" end="0:20.123" itunes:key="L1" ttm:agent="v1"><span begin="0:16.360" end="0:16.885">Тихо</span> <span begin="0:16.885" end="0:17.834">лужи</span> <span begin="0:17.834" end="0:19.685">покрывает</span> <span begin="0:19.685" end="0:20.123">лёд</span><span ttm:role="x-bg" begin="0:19.9" end="0:20.1">(ох)</span></p>
<p begin="0:20.852" end="0:23.160" itunes:key="L2"><span begin="0:20.852" end="0:21.848">Помнишь</span> <span begin="0:21.848" end="0:22.317">мы</span> <span begin="0:22.317" end="0:22.494">с</span> <span begin="0:22.494" end="0:23.160">тобою</span><span ttm:role="x-translation" xml:lang="en">Do you remember</span></p>
<p begin="0:40.000" end="0:42.000" itunes:key="L3"><span begin="0:40.000" end="0:41.000">Он&amp;она</span></p>
</div></body></tt>`

const LINE_TTML = `<tt xmlns="http://www.w3.org/ns/ttml" xmlns:itunes="http://music.apple.com/lyric-ttml-internal" itunes:timing="Line"><body><div>
<p begin="12.5s" end="15.0s">Первая строка</p>
<p begin="1:02.250" end="1:05.000">Вторая строка<br/>с переносом</p>
</div></body></tt>`

test('время TTML: секунды, минуты, часы, суффиксы', () => {
    assert.equal(parseTtmlTime('16.360'), 16.36)
    assert.equal(parseTtmlTime('1:02.5'), 62.5)
    assert.equal(parseTtmlTime('0:01:02.500'), 62.5)
    assert.equal(parseTtmlTime('12.5s'), 12.5)
    assert.equal(parseTtmlTime('1500ms'), 1.5)
    assert.equal(parseTtmlTime('abc'), null)
    assert.equal(parseTtmlTime(undefined), null)
})

test('пословный TTML: строки, слова и их время; фоновые голоса и переводы пропускаются', () => {
    const lines = parseTtml(WORD_TTML)

    assert.equal(lines.length, 3)
    assert.equal(lines[0]!.text, 'Тихо лужи покрывает лёд')
    assert.equal(lines[0]!.start, 16.36)
    assert.equal(lines[0]!.end, 20.123)
    assert.deepEqual(
        lines[0]!.words.map((word) => word.text),
        ['Тихо ', 'лужи ', 'покрывает ', 'лёд'],
    )
    assert.equal(lines[0]!.words[1]!.start, 16.885)
    assert.equal(lines[0]!.words[1]!.end, 17.834)
    assert.equal(lines[1]!.text, 'Помнишь мы с тобою')
    assert.equal(lines[2]!.text, 'Он&она')
})

test('построчный TTML: слов нет, строки с временем', () => {
    const lines = parseTtml(LINE_TTML)

    assert.equal(lines.length, 2)
    assert.equal(lines[0]!.text, 'Первая строка')
    assert.equal(lines[0]!.start, 12.5)
    assert.equal(lines[0]!.words.length, 0)
    assert.equal(lines[1]!.text, 'Вторая строка с переносом')
    assert.equal(lines[1]!.start, 62.25)
})

test('TTML в строки с таймкодами и слова: длинная пауза становится проигрышем', () => {
    const { lines, words } = ttmlToLyrics(parseTtml(WORD_TTML))

    assert.equal(lines.filter((line) => !line.isBreak).length, 3)
    // Между второй строкой (конец 23.16) и третьей (начало 40) пауза больше 6 с.
    const breakLine = lines.find((line) => line.isBreak)

    assert.ok(breakLine)
    assert.equal(breakLine!.time, 23.16)
    assert.equal(words.length, 3)
    assert.equal(words[0]!.words.length, 4)
})

test('не TTML: пустой результат', () => {
    assert.deepEqual(parseTtml('просто текст без разметки'), [])
})
