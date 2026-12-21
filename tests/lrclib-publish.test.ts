import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'

import { sha256Hex, solveChallenge, toPlainLyrics, toSyncedLyrics } from '../src/lrclib-publish.ts'

test('sha256Hex совпадает с node:crypto на границах блоков', () => {
    for (const text of ['', 'abc', 'x'.repeat(55), 'x'.repeat(56), 'x'.repeat(64), 'x'.repeat(119), 'x'.repeat(200), 'привет']) {
        assert.equal(sha256Hex(text), createHash('sha256').update(text).digest('hex'), `length ${text.length}`)
    }
})

test('solveChallenge находит nonce под лёгкую цель', async () => {
    const prefix = 'test-prefix'
    const target = '0fff' + 'f'.repeat(60)
    const nonce = await solveChallenge(prefix, target)
    const hash = createHash('sha256').update(prefix + nonce).digest('hex')

    assert.ok(hash <= target, hash)
})

test('toSyncedLyrics оставляет только строки с таймкодами', () => {
    const lrc = '[ti:Song]\n[00:01.00] Hello\nбез таймкода\n[00:02.50]\n[00:03.00]  World  '

    assert.equal(toSyncedLyrics(lrc), '[00:01.00] Hello\n[00:02.50] \n[00:03.00] World')
    assert.equal(toPlainLyrics(lrc), 'Hello\nWorld')
})
