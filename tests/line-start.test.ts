import { test } from 'node:test'
import assert from 'node:assert/strict'

import { buildMarkLines, moveLineStart, restoreSnapshot, snapshotOf } from '../src/word-marks.ts'

const lrc = '[00:10.00] один два три\n[00:20.00] четыре пять'

test('начало строки сдвигается вместе со словами и паузами', () => {
    const [line] = buildMarkLines(lrc, [{ text: 'один два три', start: 10, end: 13, words: [{ text: 'один', start: 10, end: 10.5 }, { text: 'два', start: 11, end: 12 }, { text: 'три', start: 12, end: 13 }] }])

    const delta = moveLineStart(line, 10.5)

    assert.equal(Math.round(delta * 100), 50)
    assert.equal(line.start, 10.5)
    assert.deepEqual(line.marks.map((time) => Math.round(time * 100) / 100), [10.5, 11.5, 12.5])
    assert.equal(moveLineStart(line, 10.5), 0)
})

test('отмена возвращает начало строки', () => {
    const [line] = buildMarkLines(lrc, undefined)
    const before = snapshotOf(line)

    moveLineStart(line, 9.4)
    assert.equal(line.start, 9.4)
    restoreSnapshot(line, before)
    assert.equal(line.start, 10)
})
