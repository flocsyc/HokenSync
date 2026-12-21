import { test } from 'node:test'
import assert from 'node:assert/strict'

import { parseLrc } from '../src/lyrics.ts'
import { toPlainLyrics, toSyncedLyrics } from '../src/lrclib-publish.ts'

test('parseLrc: строка с несколькими таймкодами разворачивается и ставится по времени', () => {
    const lines = parseLrc('[00:01.00][00:20.00] припев\n[00:10.00] куплет')

    assert.deepEqual(lines.map((line) => [line.text, line.time]), [['припев', 1], ['куплет', 10], ['припев', 20]])
    // Обычный файл остаётся в порядке файла, даже если время идёт не по возрастанию.
    assert.deepEqual(parseLrc('[00:20.00] б\n[00:10.00] а').map((line) => line.text), ['б', 'а'])
})

test('публикация: метки слов снимаются, несколько таймкодов разворачиваются', () => {
    assert.equal(toSyncedLyrics('[00:10.00] <00:10.10>раз <00:10.60>два<00:11.00>'), '[00:10.00] раз два')
    assert.equal(toPlainLyrics('[00:10.00] <00:10.10>раз <00:10.60>два<00:11.00>'), 'раз два')
    assert.equal(toSyncedLyrics('[00:01.00][00:20.00] припев\n[00:10.00] куплет'), '[00:01.00] припев\n[00:10.00] куплет\n[00:20.00] припев')
    assert.equal(toPlainLyrics('[00:01.00][00:20.00] припев'), 'припев\nприпев')
    // Проигрыш остаётся пустой строкой с таймкодом.
    assert.equal(toSyncedLyrics('[00:10.00] раз\n[00:14.00] '), '[00:10.00] раз\n[00:14.00] ')
})
