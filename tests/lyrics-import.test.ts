import { test } from 'node:test'
import assert from 'node:assert/strict'

import { decodeLyricsFile, parseImportedLyrics } from '../src/lyrics-import.ts'

test('decodeLyricsFile: UTF-8 с BOM и Windows-1251', () => {
    const utf8 = new TextEncoder().encode('\uFEFFПривет\r\nмир')
    assert.equal(decodeLyricsFile(utf8), 'Привет\nмир')

    // «Привет» в Windows-1251.
    const cp1251 = new Uint8Array([0xcf, 0xf0, 0xe8, 0xe2, 0xe5, 0xf2])
    assert.equal(decodeLyricsFile(cp1251), 'Привет')
})

test('LRC: метаданные, несколько таймкодов, offset, слова и форматы времени', () => {
    const file = [
        '[ti:Song]',
        '[ar:Artist]',
        '[offset:+500]',
        '[00:10.00][01:00.00]Припев',
        '[00:05,5] <00:05.50>Первая <00:06.00>строка',
        '[00:20:25]',
        '[00:21.00]',
        '[00:30] Конец',
    ].join('\n')

    const result = parseImportedLyrics(file)

    assert.equal(result.kind, 'synced')
    if (result.kind !== 'synced') return

    assert.deepEqual(
        result.lines.map((line) => [Number(line.time!.toFixed(2)), line.text, line.isBreak]),
        [
            [5, 'Первая строка', false],
            [9.5, 'Припев', false],
            [19.75, '', true],
            [29.5, 'Конец', false],
            [59.5, 'Припев', false],
        ],
    )
    assert.equal(Number(result.lastTime.toFixed(2)), 59.5)
})

test('Обычный текст: служебные теги убираются', () => {
    const result = parseImportedLyrics('[ti:Song]\nПервая строка\n\n[Припев]\nВторая')

    assert.deepEqual(result, { kind: 'plain', text: 'Первая строка\n\n[Припев]\nВторая' })
})
