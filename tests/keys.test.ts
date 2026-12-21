import { test } from 'node:test'
import assert from 'node:assert/strict'

import { artistsOverlap, makeTrackKey, normalizeKeyPart, normalizeTitle, splitArtists } from '../src/keys.ts'

test('normalizeKeyPart: только буквы и цифры в нижнем регистре', () => {
    assert.equal(normalizeKeyPart('AC/DC'), 'acdc')
    assert.equal(normalizeKeyPart(' ac dc '), 'acdc')
    assert.equal(normalizeKeyPart('Би-2'), 'би2')
    assert.equal(normalizeKeyPart(null), '')
})

test('makeTrackKey: «исполнитель|название»', () => {
    assert.equal(makeTrackKey('Back In Black', 'AC/DC'), 'acdc|backinblack')
})

test('normalizeTitle убирает скобки и служебные слова', () => {
    assert.equal(normalizeTitle('Song (Live)'), 'song')
    assert.equal(normalizeTitle('Song - Radio Edit'), normalizeTitle('Song'))
    assert.equal(normalizeTitle('Song [Remix]'), 'song')
})

test('splitArtists понимает разделители', () => {
    assert.deepEqual(splitArtists('A, B & C feat. D'), ['a', 'b', 'c', 'd'])
    assert.deepEqual(splitArtists('Макс Корж х Тима'), ['макскорж', 'тима'])
})

test('artistsOverlap: общий участник и вхождение целыми словами', () => {
    assert.ok(artistsOverlap('A', 'A, B'))
    assert.ok(artistsOverlap('A', 'A feat. B'))
    assert.ok(artistsOverlap('Макс Корж', 'Макс Корж х Тима'))
    assert.ok(!artistsOverlap('Muse', 'Museum'))
    assert.ok(!artistsOverlap('Queen', 'Queens of the Stone Age'))
    assert.ok(!artistsOverlap('', 'A'))
})

test('normalizeTitle: пометки версии убираются, слова внутри названия остаются', () => {
    assert.equal(normalizeTitle('Live Forever'), 'liveforever')
    assert.equal(normalizeTitle('Cover Me'), 'coverme')
    assert.equal(normalizeTitle('Edit the Sadness'), 'editthesadness')
    assert.equal(normalizeTitle('Live and Let Die'), 'liveandletdie')
    // Пустым результат не бывает.
    assert.equal(normalizeTitle('Version'), 'version')
    // Скобки и хвост после тире со служебным словом — убираются.
    assert.equal(normalizeTitle('Song (Live)'), 'song')
    assert.equal(normalizeTitle('Song - Remix'), 'song')
    assert.equal(normalizeTitle('Song - Radio Edit'), 'song')
    assert.equal(normalizeTitle('Song - Live at Wembley'), 'song')
    // Тире без служебного слова — часть названия.
    assert.equal(normalizeTitle('Rock - Paper'), 'rockpaper')
    assert.equal(normalizeTitle('Песня (feat. Кто-то)'), 'песня')
})
