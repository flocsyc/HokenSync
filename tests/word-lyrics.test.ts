import { test } from 'node:test'
import assert from 'node:assert/strict'

import { WordLyricsAnimator, bump, lineStateAt } from '../src/ui/word-lyrics/animator.ts'
import { letterTimings } from '../src/ui/word-lyrics/build.ts'
import type { LyricWord, LyricWordLine } from '../src/ui/word-lyrics/types.ts'

interface FakeEl {
    isConnected: boolean
    props: Map<string, string>
    classes: Set<string>
    dataset: Record<string, string>
    classList: { contains(name: string): boolean; toggle(name: string, on: boolean): void }
    style: { setProperty(name: string, value: string): void }
}

function fakeEl(): FakeEl {
    const props = new Map<string, string>()
    const classes = new Set<string>()

    return {
        isConnected: true,
        props,
        classes,
        dataset: {},
        classList: {
            contains: (name) => classes.has(name),
            toggle: (name, on) => {
                if (on) classes.add(name)
                else classes.delete(name)
            },
        },
        style: { setProperty: (name, value) => void props.set(name, value) },
    }
}

function makeLine(): { line: LyricWordLine; first: FakeEl; second: FakeEl; lineEl: FakeEl } {
    const lineEl = fakeEl()
    const first = fakeEl()
    const second = fakeEl()
    const words: LyricWord[] = [
        { el: first as unknown as HTMLElement, start: 1000, end: 1400, lift: 0, glow: 0 },
        { el: second as unknown as HTMLElement, start: 1400, end: 1800, lift: 0, glow: 0 },
    ]

    return { line: { lineEl: lineEl as unknown as HTMLElement, start: 1000, end: 1800, words, settling: false, opacity: 0.42 }, first, second, lineEl }
}

test('состояние строки по времени', () => {
    assert.equal(lineStateAt(500, 1000, 1800), 'pending')
    assert.equal(lineStateAt(1000, 1000, 1800), 'active')
    assert.equal(lineStateAt(1799, 1000, 1800), 'active')
    assert.equal(lineStateAt(1800, 1000, 1800), 'done')
})

test('горка подъёма: нуль на краях, максимум рядом с началом слова', () => {
    assert.equal(bump(0), 0)
    assert.equal(bump(1), 0)
    assert.ok(bump(0.28) > 0.99)
    assert.ok(bump(0.1) > 0 && bump(0.1) < bump(0.28))
    assert.ok(bump(0.6) < bump(0.28) && bump(0.6) > 0)
})

test('звучащая строка: заливка слов точно следует за временем', () => {
    let clock = 0
    const animator = new WordLyricsAnimator(() => clock)
    const { line, first, second, lineEl } = makeLine()

    animator.frame([line], 500)
    assert.equal(lineEl.classes.has('hs-wl-pending'), true)

    clock += 16
    animator.frame([line], 1200)
    assert.equal(lineEl.classes.has('hs-wl-active'), true)
    assert.equal(lineEl.classes.has('hs-wl-pending'), false)
    assert.equal(first.props.get('--fill'), '0.500')
    assert.equal(second.props.get('--fill'), '0.000')
})

test('слово подпрыгивает в начале звучания и возвращается к нулю', () => {
    let clock = 0
    const animator = new WordLyricsAnimator(() => clock)
    const { line, first } = makeLine()
    let maxLift = 0

    for (let position = 900; position <= 1400; position += 16) {
        clock += 16
        animator.frame([line], position)
        maxLift = Math.max(maxLift, Number(first.props.get('--lift') ?? 0))
    }

    assert.ok(maxLift > 0.5, `подъём ${maxLift}`)

    for (let position = 1400; position <= 4000; position += 16) {
        clock += 16
        animator.frame([line], position)
    }

    assert.equal(first.props.get('--lift'), '0.000')
    assert.equal(first.props.get('--glow'), '0.000')
})

test('строка допета: сразу получает hs-wl-done и вся залита, подсветка не обрывается на полслове', () => {
    let clock = 0
    const animator = new WordLyricsAnimator(() => clock)
    const { line, first, second, lineEl } = makeLine()

    for (let position = 900; position <= 1790; position += 16) {
        clock += 16
        animator.frame([line], position)
    }

    // Перед самым концом последнее слово почти залито.
    assert.ok(Number(second.props.get('--fill')) >= 0.94)

    clock += 16
    animator.frame([line], 1900)
    assert.equal(lineEl.classes.has('hs-wl-done'), true)
    assert.equal(lineEl.classes.has('hs-wl-active'), false)
    assert.equal(first.props.get('--fill'), '1.000')
    assert.equal(second.props.get('--fill'), '1.000')
})

test('перемотка назад: строка снова не звучит и залита целиком (приглушена), заливка не остаётся на полпути', () => {
    let clock = 0
    const animator = new WordLyricsAnimator(() => clock)
    const { line, first, second, lineEl } = makeLine()

    for (let position = 900; position <= 1500; position += 16) {
        clock += 16
        animator.frame([line], position)
    }

    clock += 16
    animator.frame([line], 100)
    assert.equal(lineEl.classes.has('hs-wl-pending'), true)
    assert.equal(first.props.get('--fill'), '1.000')
    assert.equal(second.props.get('--fill'), '1.000')
})

test('допетая строка гаснет плавно: сразу после последнего слова без скачков тускнеет до приглушённой', () => {
    let clock = 0
    const animator = new WordLyricsAnimator(() => clock)
    const { line, lineEl } = makeLine()
    const read = (): number => Number(lineEl.props.get('--wl-opacity') ?? 0)
    let previous = 1
    let maxStep = 0
    let started = false

    for (let position = 900; position <= 1790; position += 16) {
        clock += 16
        animator.frame([line], position)
    }

    assert.ok(read() > 0.99, `звучащая строка яркая: ${read()}`)

    for (let position = 1800; position <= 5000; position += 16) {
        clock += 16
        animator.frame([line], position)

        const value = read()

        // Затухание начинается сразу: через 160 мс после конца строка уже заметно тусклее.
        if (position >= 1800 + 160 && position < 1800 + 180 && value < 0.95) started = true

        maxStep = Math.max(maxStep, previous - value)
        assert.ok(value <= previous + 1e-9, 'яркость не должна расти при затухании')
        previous = value
    }

    assert.equal(started, true)
    assert.ok(maxStep < 0.03, `скачок яркости за кадр ${maxStep}`)
    assert.equal(read(), 0.42)
})

test('анимации отключены: яркость меняется сразу', () => {
    let clock = 0
    const animator = new WordLyricsAnimator(() => clock, () => true)
    const { line, lineEl } = makeLine()

    clock += 16
    animator.frame([line], 1200)
    assert.equal(lineEl.props.get('--wl-opacity'), '1.000')

    clock += 16
    animator.frame([line], 1900)
    assert.equal(lineEl.props.get('--wl-opacity'), '0.420')
})

test('перемотка вперёд за конец строки: строка не вспыхивает, а остаётся приглушённой', () => {
    let clock = 0
    const animator = new WordLyricsAnimator(() => clock)
    const { line, lineEl } = makeLine()

    clock += 16
    animator.frame([line], 100)
    clock += 16
    animator.frame([line], 2300)

    assert.ok(Number(lineEl.props.get('--wl-opacity')) <= 0.43)
})

test('короткие слова поднимаются почти так же, как длинные, в том числе последнее слово строки', () => {
    let clock = 0
    const animator = new WordLyricsAnimator(() => clock)
    const lineEl = fakeEl()
    const els = [fakeEl(), fakeEl(), fakeEl()]
    const spans: Array<[number, number]> = [[1000, 1090], [1090, 1180], [1180, 1270]]
    const words: LyricWord[] = els.map((el, i) => ({ el: el as unknown as HTMLElement, start: spans[i][0], end: spans[i][1], lift: 0, glow: 0 }))
    const line: LyricWordLine = { lineEl: lineEl as unknown as HTMLElement, start: 1000, end: 1270, words, settling: false, opacity: 0.42 }
    const peaks = [0, 0, 0]

    for (let position = 900; position <= 2200; position += 16) {
        clock += 16
        animator.frame([line], position)
        els.forEach((el, i) => {
            peaks[i] = Math.max(peaks[i], Number(el.props.get('--lift') ?? 0))
        })
    }

    for (const peak of peaks) assert.ok(peak > 0.75, `подъём короткого слова слишком слабый: ${peak}`)
})

test('долгое слово делится на буквы с равными долями времени, короткое остаётся целым', () => {
    const letters = letterTimings('море', 1000, 3000)

    assert.ok(letters)
    assert.equal(letters.map((item) => item.char).join(''), 'море')
    assert.equal(letters[0].start, 1000)
    assert.equal(letters[3].end, 3000)
    assert.equal(letters[1].start, letters[0].end)
    assert.equal(letterTimings('море', 1000, 1500), null)
    assert.equal(letterTimings('я', 1000, 3000), null)
})
