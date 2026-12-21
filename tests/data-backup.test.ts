import { test } from 'node:test'
import assert from 'node:assert/strict'

import { isTrustedCoverUrl, restoreBackup } from '../src/data-backup.ts'
import { getAllSavedLyrics, isCustomLyricsDisabled } from '../src/storage.ts'

test('restoreBackup отбрасывает чужие поля и плохие значения', async () => {
    const file = {
        app: 'HokenSync',
        schema: 1,
        lyrics: [
            {
                title: 'Song',
                artist: 'Artist',
                lrc: '[00:01.00] Hi',
                savedAt: 5,
                coverUrl: 'javascript:alert(1)',
                evil: '<img onerror=alert(1)>',
                sections: [{ before: 0, label: 'Припев' }, { before: 'x', label: 1 }],
            },
            { title: 'Broken' },
        ],
        disabled: { 'artist|song': true, other: 'yes' },
    }

    const result = await restoreBackup(JSON.stringify(file))
    const [saved] = getAllSavedLyrics()

    assert.equal(result.added, 1)
    assert.equal(result.skipped, 1)
    assert.equal(saved.coverUrl, undefined)
    assert.equal((saved as unknown as Record<string, unknown>).evil, undefined)
    assert.deepEqual(saved.sections, [{ before: 0, label: 'Припев' }])
    assert.ok(isCustomLyricsDisabled('Artist', 'Song'))
})

test('restoreBackup не принимает чужие файлы', async () => {
    await assert.rejects(restoreBackup('{"app":"Other","lyrics":[]}'))
    await assert.rejects(restoreBackup('not json'))
})

test('обложка из копии: только https на серверы Яндекса и data:image', () => {
    assert.equal(isTrustedCoverUrl('https://avatars.yandex.net/get-music-content/123/abc/300x300'), true)
    assert.equal(isTrustedCoverUrl('data:image/png;base64,AAAA'), true)
    assert.equal(isTrustedCoverUrl('http://avatars.yandex.net/x'), false)
    assert.equal(isTrustedCoverUrl('https://evil.example/yandex.net'), false)
    assert.equal(isTrustedCoverUrl('https://avatars.yandex.net.evil.example/x'), false)
    assert.equal(isTrustedCoverUrl('https://tracker.example/pixel.png'), false)
    assert.equal(isTrustedCoverUrl('javascript:alert(1)'), false)
    assert.equal(isTrustedCoverUrl('не адрес'), false)
})
