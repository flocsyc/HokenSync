import { test } from 'node:test'
import assert from 'node:assert/strict'

import { isDebugEnabled, setDebugFromSettings } from '../src/log.ts'

test('журнал включается переключателем из настроек и выключается им же', () => {
    setDebugFromSettings(false)
    assert.equal(isDebugEnabled(), false)
    setDebugFromSettings(true)
    assert.equal(isDebugEnabled(), true)
    setDebugFromSettings(false)
    assert.equal(isDebugEnabled(), false)
})
