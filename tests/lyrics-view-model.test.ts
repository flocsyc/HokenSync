import { test } from 'node:test'
import assert from 'node:assert/strict'

import { attachWords, buildViewEntries, findActiveIndex, waitState, type LineEntry } from '../src/lyrics-view-model.ts'

test('строки, метки частей и вступление точками', () => {
    const entries = buildViewEntries('[00:10.00] Первая\n[00:14.00] Вторая\n[00:20.00]\n[00:30.00] Третья', [
        { before: 0, label: 'Куплет' },
        { before: 2, label: 'Припев' },
    ])

    assert.deepEqual(entries, [
        { kind: 'break', start: 0, end: 10 },
        { kind: 'line', start: 10, text: 'Первая', labels: ['Куплет'] },
        { kind: 'line', start: 14, text: 'Вторая', labels: [] },
        { kind: 'break', start: 20, end: 30 },
        { kind: 'line', start: 30, text: 'Третья', labels: ['Припев'] },
    ])
})

// Маркер конца гасит последнюю строку: он остаётся записью, но точками не рисуется (ending).
test('короткое вступление точками не показывается, а маркер конца после последней строки гасит её', () => {
    const entries = buildViewEntries('[00:01.00] Раз\n[00:05.00]', [], 12)

    assert.deepEqual(entries, [
        { kind: 'line', start: 1, text: 'Раз', labels: [] },
        { kind: 'break', start: 5, end: 12, ending: true },
    ])

    assert.equal(findActiveIndex(entries, 3), 0)
    assert.equal(findActiveIndex(entries, 6), 1)
})

test('без маркера конца последняя строка остаётся активной до конца песни', () => {
    const entries = buildViewEntries('[00:01.00] Раз\n[00:05.00] Два', [], 12)

    assert.equal(entries.length, 2)
    assert.equal(findActiveIndex(entries, 11), 1)
})

test('findActiveIndex: до первой записи -1', () => {
    const entries = buildViewEntries('[00:10.00] Первая\n[00:14.00] Вторая')

    assert.equal(findActiveIndex(entries, 1), 0)
    assert.equal(findActiveIndex(entries, 10), 1)
    assert.equal(findActiveIndex(entries, 20), 2)
    assert.equal(findActiveIndex([], 5), -1)
})

test('полоса ожидания заполняется за проигрыш и уходит к его концу', () => {
    const entry = { kind: 'break' as const, start: 0, end: 10 }

    assert.equal(waitState(entry, 0).progress, 0)
    assert.ok(Math.abs(waitState(entry, 4.5).progress - 0.5) < 0.001)
    assert.equal(waitState(entry, 9).progress, 1)
    assert.equal(waitState(entry, 9).exit, 0)
    assert.ok(waitState(entry, 9.5).exit > 0.4)
    assert.equal(waitState(entry, 10).active, false)
    assert.equal(waitState(entry, 5).active, true)
})

test('обычный текст без таймкодов: строки без времени, абзацы сохраняются, ничего не подсвечивается', async () => {
    const { buildPlainEntries } = await import('../src/lyrics-view-model.ts')
    const entries = buildPlainEntries('Раз\r\nДва\n\nТри')

    assert.deepEqual(entries, [
        { kind: 'line', start: Number.POSITIVE_INFINITY, text: 'Раз', labels: [] },
        { kind: 'line', start: Number.POSITIVE_INFINITY, text: 'Два', labels: [] },
        { kind: 'line', start: Number.POSITIVE_INFINITY, text: 'Три', labels: [], gapBefore: true },
    ])
    assert.equal(findActiveIndex(entries, 9999), -1)
})

test('слова подключаются к строке, если совпали и время, и текст', () => {
    const entries = buildViewEntries('[00:16.36] Тихо лужи покрывает лёд\n[00:20.85] Помнишь мы с тобою', [], 60)
    const words = [{ text: 'Тихо ', start: 16.36, end: 16.885 }]

    attachWords(entries, [
        { text: 'Тихо лужи покрывает лёд', start: 16.36, end: 20.12, words },
        { text: 'Помнишь, мы с тобою!', start: 20.852, end: 23.16, words: [{ text: 'Помнишь ', start: 20.852, end: 21.848 }] },
    ])

    const lines = entries.filter((entry): entry is LineEntry => entry.kind === 'line')

    assert.equal(lines[0].words, words)
    // Знаки и регистр не мешают: сравниваются только буквы и цифры.
    assert.equal(lines[1].words?.length, 1)
})

test('слова не подключаются, если текст строки изменили или время ушло', () => {
    const entries = buildViewEntries('[00:16.36] Тихо лужи другим текстом\n[00:40.00] Тихо лужи покрывает лёд', [], 60)

    attachWords(entries, [{ text: 'Тихо лужи покрывает лёд', start: 16.36, end: 20.12, words: [{ text: 'Тихо ', start: 16.36, end: 16.885 }] }])

    const lines = entries.filter((entry): entry is LineEntry => entry.kind === 'line')

    assert.equal(lines[0].words, undefined)
    assert.equal(lines[1].words, undefined)
})

test('слова сдвигаются вместе со строкой, если время строки изменили', () => {
    // В редакторе всё сдвинули на +2 с: строка стала на 16.36 + 2, слова должны поехать на столько же.
    const entries = buildViewEntries('[00:18.36] Тихо лужи покрывает лёд', [], 60)

    attachWords(entries, [{ text: 'Тихо лужи покрывает лёд', start: 16.36, end: 20.12, words: [{ text: 'Тихо ', start: 16.36, end: 16.885 }] }])

    const [line] = entries.filter((entry): entry is LineEntry => entry.kind === 'line')

    assert.ok(Math.abs(line.words![0].start - 18.36) < 1e-9)
    assert.ok(Math.abs(line.words![0].end - 18.885) < 1e-9)
})

test('одинаковые строки припева берут свои повторы по порядку', () => {
    const entries = buildViewEntries('[00:10.00] Яхта парус в этом мире\n[00:20.00] Другая строка\n[00:30.00] Яхта парус в этом мире', [], 60)
    const first = [{ text: 'Яхта ', start: 10, end: 10.5 }]
    const second = [{ text: 'Яхта ', start: 30, end: 30.5 }]

    attachWords(entries, [
        { text: 'Яхта парус в этом мире', start: 10, end: 14, words: first },
        { text: 'Другая строка', start: 20, end: 24, words: [{ text: 'Другая ', start: 20, end: 21 }] },
        { text: 'Яхта парус в этом мире', start: 30, end: 34, words: second },
    ])

    const lines = entries.filter((entry): entry is LineEntry => entry.kind === 'line')

    assert.equal(lines[0].words, first)
    assert.equal(lines[2].words, second)
})

test('удалённая или изменённая строка не сбивает остальные', () => {
    const entries = buildViewEntries('[00:10.00] Первая строка текста\n[00:30.00] Третья строка текста', [], 60)
    const third = [{ text: 'Третья ', start: 30, end: 31 }]

    attachWords(entries, [
        { text: 'Первая строка текста', start: 10, end: 14, words: [{ text: 'Первая ', start: 10, end: 11 }] },
        { text: 'Вторая строка текста', start: 20, end: 24, words: [{ text: 'Вторая ', start: 20, end: 21 }] },
        { text: 'Третья строка текста', start: 30, end: 34, words: third },
    ])

    const lines = entries.filter((entry): entry is LineEntry => entry.kind === 'line')

    assert.equal(lines[1].words, third)
})

test('describeWordAlignment: числа по словам без текста, предупреждение о словах за началом следующей записи', async () => {
    const { describeWordAlignment } = await import('../src/lyrics-view-model.ts')
    const entries = [
        { kind: 'line', start: 10, text: 'раз два три', labels: [], words: [{ text: 'раз ', start: 10, end: 11 }, { text: 'два ', start: 11, end: 12 }, { text: 'три', start: 12, end: 15 }] },
        { kind: 'break', start: 14, end: 20 },
    ] as never[]
    const rows = describeWordAlignment(entries)

    assert.equal(rows.length, 1)
    assert.match(rows[0], /старт 10\.00, следующая запись 14\.00 \(проигрыш\); слов 3 \(в тексте 3\)/)
    assert.match(rows[0], /0\.00\+1\.00 1\.00\+1\.00 2\.00\+3\.00/)
    assert.match(rows[0], /ВНИМАНИЕ: слова кончаются на 1\.00 с позже/)
})

test('слова строки не заходят за начало следующей записи: текст гаснет, когда строка сменилась', () => {
    const entries = buildViewEntries('[00:10.00] Первая строка\n[00:14.00] Вторая строка', [], 60)

    attachWords(entries, [
        { text: 'Первая строка', start: 10, end: 15, words: [{ text: 'Первая ', start: 10, end: 11 }, { text: 'строка', start: 13, end: 15 }] },
        { text: 'Вторая строка', start: 14, end: 18, words: [{ text: 'Вторая ', start: 14, end: 16 }, { text: 'строка', start: 16, end: 18 }] },
    ])

    const lines = entries.filter((entry): entry is LineEntry => entry.kind === 'line')

    assert.equal(lines[0].words?.[1].end, 14)
    assert.equal(lines[1].words?.[1].end, 18)
})
