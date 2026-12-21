import { test } from 'node:test'
import assert from 'node:assert/strict'

import { getSavedLyrics, migrateSavedKeys, saveLyrics, setLyricsOff, isLyricsOff } from '../src/storage.ts'

const lrc = '[00:01.00] строка'

test('смена порядка исполнителей: свой текст переносится по id трека', () => {
    saveLyrics({ title: 'Дуэт', artist: 'Alpha', lrc, savedAt: 1, trackId: '10', duration: 200 })
    setLyricsOff('Alpha', 'Дуэт', true)
    assert.equal(getSavedLyrics('Дуэт', 'Beta'), null)

    const moved = migrateSavedKeys({ id: '10', title: 'Дуэт', artist: 'Beta', duration: 200, artists: [{ name: 'Beta' }, { name: 'Alpha' }] })

    assert.equal(moved, true)
    assert.equal(getSavedLyrics('Дуэт', 'Beta')?.artist, 'Beta')
    assert.equal(getSavedLyrics('Дуэт', 'Alpha'), null)
    assert.equal(isLyricsOff('Beta', 'Дуэт'), true)
    assert.equal(isLyricsOff('Alpha', 'Дуэт'), false)
})

test('запись без id переносится только если длительность совпала', () => {
    saveLyrics({ title: 'Одноимённая', artist: 'Alpha', lrc, savedAt: 1, duration: 200 })

    const other = migrateSavedKeys({ id: '20', title: 'Одноимённая', artist: 'Beta', duration: 250, artists: [{ name: 'Beta' }, { name: 'Alpha' }] })

    assert.equal(other, false)
    assert.ok(getSavedLyrics('Одноимённая', 'Alpha'))

    const same = migrateSavedKeys({ id: '21', title: 'Одноимённая', artist: 'Beta', duration: 201, artists: [{ name: 'Beta' }, { name: 'Alpha' }] })

    assert.equal(same, true)
    assert.ok(getSavedLyrics('Одноимённая', 'Beta'))
})

test('чужой id или уже есть запись под нынешним ключом: ничего не переносится', () => {
    saveLyrics({ title: 'Третья', artist: 'Alpha', lrc, savedAt: 1, trackId: '30' })
    assert.equal(migrateSavedKeys({ id: '31', title: 'Третья', artist: 'Beta', artists: [{ name: 'Beta' }, { name: 'Alpha' }] }), false)

    saveLyrics({ title: 'Третья', artist: 'Beta', lrc, savedAt: 1, trackId: '31' })
    assert.equal(migrateSavedKeys({ id: '30', title: 'Третья', artist: 'Beta', artists: [{ name: 'Beta' }, { name: 'Alpha' }] }), false)
    assert.ok(getSavedLyrics('Третья', 'Alpha'))
})
