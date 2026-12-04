import { test } from 'node:test'
import assert from 'node:assert/strict'

import { readableOn } from '../src/ui/cover-palette.ts'

// Значок на кнопке воспроизведения: тёмный на светлой обложке, белый на тёмной.
test('на жёлтом и светлом фоне значок тёмный', () => {
    assert.equal(readableOn([250, 205, 40]), '#14141a')
    assert.equal(readableOn([200, 200, 200]), '#14141a')
})

test('на синем, фиолетовом и тёмном фоне значок белый', () => {
    assert.equal(readableOn([40, 60, 200]), '#ffffff')
    assert.equal(readableOn([154, 110, 255]), '#ffffff')
    assert.equal(readableOn([30, 30, 30]), '#ffffff')
})
