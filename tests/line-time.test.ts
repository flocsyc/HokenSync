import assert from 'node:assert/strict'
import test from 'node:test'

import { adjustLineTime } from '../src/sync.ts'

const text = (name: string, time: number) => ({ text: name, time })
const pause = (time: number) => ({ text: '', time, isBreak: true })

// Новая строка N вставлена после a, то есть перед проигрышем, а звучит после него.
test('строка текста проходит через проигрыш вперёд и возвращается его новый номер', () => {
    const lines = [text('a', 10), text('N', 12), pause(14), text('b', 30)]

    const position = adjustLineTime(lines, 1, 5)

    assert.equal(position, 2)
    assert.deepEqual(lines.map((line) => line.text || '·'), ['a', '·', 'N', 'b'])
    assert.equal(lines[2].time, 17)
    assert.equal(lines[1].time, 14)
})

test('строка проходит через проигрыш и назад', () => {
    const lines = [text('a', 10), pause(14), text('N', 20), text('b', 30)]

    const position = adjustLineTime(lines, 2, -8)

    assert.equal(position, 1)
    assert.deepEqual(lines.map((line) => line.text || '·'), ['a', 'N', '·', 'b'])
    assert.equal(lines[1].time, 12)
})

test('через соседнюю строку текста по-прежнему не проходит', () => {
    const lines = [text('a', 10), text('N', 12), text('b', 20)]

    const position = adjustLineTime(lines, 1, 30)

    assert.equal(position, 1)
    assert.ok((lines[1].time as number) < 20)
})

test('после прохода строка не уходит за следующую строку текста', () => {
    const lines = [text('a', 10), text('N', 12), pause(14), text('b', 30)]

    adjustLineTime(lines, 1, 100)

    assert.deepEqual(lines.map((line) => line.text || '·'), ['a', '·', 'N', 'b'])
    assert.ok((lines[2].time as number) < 30)
})

test('маркер конца последней строки строка не проходит', () => {
    const lines = [text('a', 10), text('N', 12), pause(20)]

    const position = adjustLineTime(lines, 1, 30)

    assert.equal(position, 1)
    assert.deepEqual(lines.map((line) => line.text || '·'), ['a', 'N', '·'])
    assert.ok((lines[1].time as number) < 20)
})
