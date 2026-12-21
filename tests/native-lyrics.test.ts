import { test } from 'node:test'
import assert from 'node:assert/strict'

import { readNativeText } from '../src/native-lyrics.ts'
import { bindHostApi } from '../src/pulsesync.ts'

function mockApi(texts: Record<string, Record<string, string>>, calls: string[]): never {
    return {
        player: { onChange: () => () => {}, getSnapshot: async () => ({}) },
        client: {},
        settings: { getCurrent: () => ({}), onChange: () => () => {} },
        resources: {
            getLyrics: async (id: string, format: string) => {
                calls.push(`${id}:${format}`)

                const text = texts[id]?.[format]

                if (text === undefined) throw new Error('Request failed with status code 404')

                return text
            },
        },
    } as never
}

test('родной текст Яндекса: нужен текст с таймкодами; 404 и текст без таймкодов — «нет текста», повторно не спрашиваем', async () => {
    const calls: string[] = []

    bindHostApi(
        mockApi(
            {
                '10': { LRC: '[00:01.00] Привет\n[00:02.00] Мир' },
                '20': { TEXT: 'Просто\nтекст' },
                '40': { LRC: 'Просто\nтекст без таймкодов' },
            },
            calls,
        ),
    )

    assert.deepEqual(await readNativeText('10'), { synced: true, text: '[00:01.00] Привет\n[00:02.00] Мир' })
    // Текст без таймкодов HokenSync считает отсутствующим: дальше автопоиск в LRCLIB или своя разметка.
    assert.equal(await readNativeText('20'), null)
    assert.equal(await readNativeText('30'), null)
    assert.equal(await readNativeText('30'), null)
    assert.equal(await readNativeText('40'), null)
    assert.equal(await readNativeText('40'), null)
    assert.equal(await readNativeText('uuid-not-a-number'), null)

    // Спрашиваем LRC, а после 404 один раз обычный TEXT (чтобы знать, есть ли текст без таймкодов); «нет текста» берётся
    // из кэша, нечисловой id не спрашиваем.
    assert.deepEqual(calls, ['10:LRC', '20:LRC', '20:TEXT', '30:LRC', '30:TEXT', '40:LRC'])

    bindHostApi(null)
})
