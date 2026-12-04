import assert from 'node:assert/strict'
import test from 'node:test'

import { scoreCandidate, toVariant } from '../src/lyrics-search.ts'
import { composeTitle } from '../src/pulsesync.ts'

function confident(track: Parameters<typeof scoreCandidate>[0], candidate: Parameters<typeof scoreCandidate>[1]): boolean {
    return toVariant(track, candidate, scoreCandidate(track, candidate), 'search-title').confident
}

// Яндекс: «No Time To Die» + пометка «Original Mix», исполнитель «Billie Bullish». LRCLIB: «No Time To Die (Original Mix)», «Billie Eilish».
const withLabel = {
    id: 1,
    trackName: 'No Time To Die (Original Mix)',
    artistName: 'Billie Eilish',
    duration: 240,
    syncedLyrics: '[00:01.00] a',
    plainLyrics: 'a',
}

test('composeTitle: пометка дописывается в скобках, повторно не добавляется', () => {
    assert.equal(composeTitle('Кофе мой друг', 'Live At Adrenaline Stadium'), 'Кофе мой друг (Live At Adrenaline Stadium)')
    assert.equal(composeTitle('Кофе мой друг', '(Live At Adrenaline Stadium)'), 'Кофе мой друг (Live At Adrenaline Stadium)')
    assert.equal(composeTitle('Song (Live)', 'Live'), 'Song (Live)')
    assert.equal(composeTitle('Song', undefined), 'Song')
})

test('название с пометкой совпадает с записью с пометкой, длительность близка: уверенный текст', () => {
    const track = { title: 'No Time To Die (Original Mix)', baseTitle: 'No Time To Die', version: 'Original Mix', artist: 'Billie Bullish', duration: 240 }

    assert.equal(confident(track, withLabel), true)
})

test('длительность другая: уверенным не становится', () => {
    const track = { title: 'No Time To Die (Original Mix)', baseTitle: 'No Time To Die', version: 'Original Mix', artist: 'Billie Bullish', duration: 200 }

    assert.equal(confident(track, withLabel), false)
})

test('у концертной версии оригинал (запись без пометки) не подставляется сам, даже если исполнитель и длительность совпали', () => {
    const original = { id: 2, trackName: 'Кофе мой друг', artistName: 'Артист', duration: 279, syncedLyrics: '[00:01.00] a', plainLyrics: 'a' }
    const live = { title: 'Кофе мой друг (Live At Adrenaline Stadium)', baseTitle: 'Кофе мой друг', version: 'Live At Adrenaline Stadium', artist: 'Артист', duration: 279 }
    const studio = { title: 'Кофе мой друг', baseTitle: 'Кофе мой друг', artist: 'Артист', duration: 279 }

    assert.equal(confident(live, original), false)
    assert.equal(confident(studio, original), true)
})

test('запись с той же пометкой у концертной версии подходит', () => {
    const record = { id: 3, trackName: 'Кофе мой друг (Live At Adrenaline Stadium)', artistName: 'Артист', duration: 279, syncedLyrics: '[00:01.00] a', plainLyrics: 'a' }
    const live = { title: 'Кофе мой друг (Live At Adrenaline Stadium)', baseTitle: 'Кофе мой друг', version: 'Live At Adrenaline Stadium', artist: 'Артист', duration: 279 }

    assert.equal(confident(live, record), true)
})
