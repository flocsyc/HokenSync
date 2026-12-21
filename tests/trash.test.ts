import { test } from 'node:test'
import assert from 'node:assert/strict'

import { clearTrash, deleteLyrics, getSavedLyrics, getStorageUsage, loadTrash, removeFromTrash, restoreFromTrash, saveLyrics } from '../src/storage.ts'

const lrc = '[00:01.00] строка'

test('удалённый свой текст попадает в «Удалённые» и возвращается', () => {
    clearTrash()
    saveLyrics({ title: 'Корзина', artist: 'Тест', lrc, savedAt: 1, trackId: '77' })
    deleteLyrics('Тест', 'Корзина')

    assert.equal(getSavedLyrics('Корзина', 'Тест'), null)
    assert.equal(loadTrash().length, 1)

    const [item] = loadTrash()

    assert.equal(restoreFromTrash(item.deletedAt), 'ok')
    assert.equal(getSavedLyrics('Корзина', 'Тест')?.trackId, '77')
    assert.equal(loadTrash().length, 0)
})

test('если для песни уже есть другой текст, возврат его не затирает', () => {
    clearTrash()
    saveLyrics({ title: 'Дубль', artist: 'Тест', lrc, savedAt: 1 })
    deleteLyrics('Тест', 'Дубль')
    saveLyrics({ title: 'Дубль', artist: 'Тест', lrc: '[00:02.00] другая', savedAt: 2 })

    const [item] = loadTrash()

    assert.equal(restoreFromTrash(item.deletedAt), 'exists')
    assert.equal(getSavedLyrics('Дубль', 'Тест')?.lrc, '[00:02.00] другая')
    removeFromTrash(item.deletedAt)
    assert.equal(loadTrash().length, 0)
})

test('текст, который не пропадает, а переезжает, в «Удалённые» не кладётся; хранится не больше 10', () => {
    clearTrash()
    saveLyrics({ title: 'Переезд', artist: 'Тест', lrc, savedAt: 1 })
    deleteLyrics('Тест', 'Переезд', false)
    assert.equal(loadTrash().length, 0)

    for (let index = 0; index < 12; index += 1) {
        saveLyrics({ title: `Песня ${index}`, artist: 'Тест', lrc, savedAt: index })
        deleteLyrics('Тест', `Песня ${index}`)
    }

    assert.equal(loadTrash().length, 10)
    assert.equal(loadTrash()[0].lyrics.title, 'Песня 11')
})

test('заполненность хранилища считается по факту', () => {
    const usage = getStorageUsage()

    assert.ok(usage.used > 0)
    assert.ok(usage.share > 0 && usage.share < 1)
})
