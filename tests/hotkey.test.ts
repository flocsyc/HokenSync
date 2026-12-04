import { test } from 'node:test'
import assert from 'node:assert/strict'

import { matchesHotkey } from '../src/hoken-settings.ts'

const key = (init: Partial<KeyboardEvent> & { altGraph?: boolean }) =>
    ({ code: 'KeyL', ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, ...init, getModifierState: (name: string) => name === 'AltGraph' && Boolean(init.altGraph) }) as unknown as KeyboardEvent

test('Ctrl+Alt+L открывает, AltGr+L (буква «ł») — нет', () => {
    assert.ok(matchesHotkey(key({ ctrlKey: true, altKey: true }), 'Ctrl+Alt+L'))
    assert.ok(!matchesHotkey(key({ ctrlKey: true, altKey: true, altGraph: true }), 'Ctrl+Alt+L'))
    assert.ok(!matchesHotkey(key({ ctrlKey: true }), 'Ctrl+Alt+L'))
})
