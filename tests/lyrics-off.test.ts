import { test } from 'node:test'
import assert from 'node:assert/strict'

import { isFoundDisabled, isLyricsOff, saveLyrics, setFoundDisabled, setLyricsOff } from '../src/storage.ts'

test('«без текста» запоминается для песни и не задевает другие', () => {
    assert.equal(isLyricsOff('Артист', 'Песня'), false)
    setLyricsOff('Артист', 'Песня', true)
    assert.equal(isLyricsOff('Артист', 'Песня'), true)
    assert.equal(isLyricsOff('Артист', 'Другая песня'), false)
    setLyricsOff('Артист', 'Песня', false)
    assert.equal(isLyricsOff('Артист', 'Песня'), false)
})

test('сохранение своего текста снимает «без текста»', () => {
    setLyricsOff('Артист', 'Песня 2', true)
    saveLyrics({ artist: 'Артист', title: 'Песня 2', lines: [], updatedAt: Date.now() } as never)
    assert.equal(isLyricsOff('Артист', 'Песня 2'), false)
})

test('«найденный текст отключён» запоминается отдельно от тумблера «без текста»', () => {
    setFoundDisabled('Артист', 'Песня 3', true)
    assert.equal(isFoundDisabled('Артист', 'Песня 3'), true)
    assert.equal(isLyricsOff('Артист', 'Песня 3'), false)
    assert.equal(isFoundDisabled('Артист', 'Другая'), false)
    setFoundDisabled('Артист', 'Песня 3', false)
    assert.equal(isFoundDisabled('Артист', 'Песня 3'), false)
})
