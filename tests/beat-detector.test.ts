import { test } from 'node:test'
import assert from 'node:assert/strict'

import { BeatDetector, analyzeBass } from '../src/beat-detector.ts'

// Проверка детектора ударов на синтетическом звуке: бочка с «щелчком» и падением тона, сплошной бас, хэты, ноты пианино.
// Кадры идут как в приложении: ~60 в секунду, в каждом последние 2048 отсчётов.
const SAMPLE_RATE = 48000
const WINDOW = 2048

interface Scenario {
    bpm?: number
    kickHz?: number
    kickTau?: number
    kickAmp?: number
    sustainBass?: number
    hats?: number
    seconds?: number
    pianoLow?: boolean
}

function noise(seed: number): () => number {
    let state = seed

    return () => (state = (state * 1664525 + 1013904223) >>> 0) / 4294967296 - 0.5
}

function render(scenario: Scenario): { signal: Float32Array; kicks: number[] } {
    const { bpm = 120, kickHz = 55, kickTau = 0.09, kickAmp = 0.6, sustainBass = 0, hats = 0, seconds = 12 } = scenario
    const signal = new Float32Array(SAMPLE_RATE * seconds)
    const random = noise(7)
    const beat = 60 / bpm
    const kicks: number[] = []

    if (kickAmp > 0) for (let time = 1; time < seconds - 0.5; time += beat) kicks.push(time)

    for (const kick of kicks) {
        const start = Math.floor(kick * SAMPLE_RATE)

        for (let index = 0; index < SAMPLE_RATE * 0.5 && start + index < signal.length; index++) {
            const t = index / SAMPLE_RATE
            const frequency = kickHz * (1 + 1.5 * Math.exp(-t / 0.02))

            signal[start + index]! += kickAmp * Math.sin(2 * Math.PI * frequency * t) * Math.exp(-t / kickTau)
        }
    }

    for (let index = 0; index < signal.length; index++) {
        const t = index / SAMPLE_RATE

        if (sustainBass) signal[index]! += sustainBass * Math.sin(2 * Math.PI * 49 * t)
        if (hats) signal[index]! += hats * random() * (Math.floor(t / (beat / 2)) % 2 === 1 ? 1 : 0.2)
    }

    if (scenario.pianoLow) {
        const notes = [65.4, 73.4, 82.4, 98]

        for (let note = 0; note < seconds * 2 - 2; note++) {
            const base = notes[note % notes.length]!
            const start = Math.floor((1 + note * 0.5) * SAMPLE_RATE)

            for (let index = 0; index < SAMPLE_RATE * 1.2 && start + index < signal.length; index++) {
                const t = index / SAMPLE_RATE
                const envelope = Math.min(1, t / 0.005) * Math.exp(-t / 0.7)
                const tone = (multiple: number) => Math.sin(2 * Math.PI * base * multiple * t)

                signal[start + index]! += envelope * (0.16 * tone(1) + 0.2 * tone(2) + 0.18 * tone(3) + 0.12 * tone(4))
            }
        }
    }

    return { signal, kicks }
}

function detect(scenario: Scenario): { kicks: number[]; hits: number[] } {
    const { signal, kicks } = render(scenario)
    const detector = new BeatDetector()
    const hits: number[] = []

    for (let ms = 0; ms < signal.length / SAMPLE_RATE * 1000; ms += 1000 / 60) {
        const end = Math.floor((ms / 1000) * SAMPLE_RATE)

        if (end < WINDOW) continue

        const reading = analyzeBass(signal.subarray(end - WINDOW, end), SAMPLE_RATE)

        if (detector.push(reading.bass, ms, reading.share, reading.mid) > 0) hits.push(ms / 1000)
    }

    return { kicks, hits }
}

// Удар засчитан, если срабатывание пришло сразу после бочки (до 140 мс позже).
function score(result: { kicks: number[]; hits: number[] }): { found: number; late: number; fraction: number } {
    let found = 0
    let lateSum = 0

    for (const kick of result.kicks) {
        const hit = result.hits.find((time) => time >= kick - 0.02 && time <= kick + 0.14)

        if (hit !== undefined) {
            found++
            lateSum += hit - kick
        }
    }

    return { found, late: found ? lateSum / found : 0, fraction: result.kicks.length ? found / result.kicks.length : 0 }
}

test('детектор ловит чистую бочку почти без пропусков и вовремя', () => {
    const result = score(detect({ hats: 0.15 }))

    assert.ok(result.fraction > 0.85, `найдено ${result.found}`)
    assert.ok(result.late < 0.06, `задержка ${result.late}`)
})

test('детектор ловит бочку поверх сплошного баса (раньше такие удары терялись)', () => {
    const result = score(detect({ sustainBass: 0.25, hats: 0.1 }))

    assert.ok(result.fraction > 0.85, `найдено ${result.found}`)
    assert.ok(result.late < 0.07, `задержка ${result.late}`)
})

test('детектор ловит бочку с долгим хвостом (808)', () => {
    const result = score(detect({ kickTau: 0.35, hats: 0.1 }))

    assert.ok(result.fraction > 0.85, `найдено ${result.found}`)
})

test('низкие ноты пианино с гармониками почти не дают ударов', () => {
    const { hits } = detect({ kickAmp: 0, pianoLow: true })

    assert.ok(hits.length <= 5, `ложных ударов ${hits.length}`)
})
