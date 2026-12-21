import { test } from 'node:test'
import assert from 'node:assert/strict'

import { formatTime, parseLrc } from '../src/lyrics.ts'

test('formatTime', () => {
    assert.equal(formatTime(0), '00:00.00')
    assert.equal(formatTime(75.5), '01:15.50')
    assert.equal(formatTime(Number.NaN), '00:00.00')
    assert.equal(formatTime(-3), '00:00.00')
})

test('parseLrc: время, текст и проигрыши', () => {
    const lines = parseLrc('[00:01.00] Hello\n[01:02.5]\nмусор\n[00:03.00]\u200B')

    assert.deepEqual(lines, [
        { text: 'Hello', time: 1, isBreak: false },
        { text: '', time: 62.5, isBreak: true },
        { text: '', time: 3, isBreak: true },
    ])
})
