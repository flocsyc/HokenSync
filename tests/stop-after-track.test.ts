import { test } from 'node:test'
import assert from 'node:assert/strict'

import { CROSSFADE_LEAD_SECONDS, END_MARGIN_SECONDS, FADE_SECONDS, fadeFactor, fadeSpan, pauseMargin } from '../src/stop-after-track.ts'

test('без данных о переходе: затухание две секунды, пауза за 0,8 с до конца', () => {
    assert.equal(pauseMargin(200, null), END_MARGIN_SECONDS)
    assert.equal(fadeSpan(200, null), END_MARGIN_SECONDS + FADE_SECONDS)
    assert.equal(pauseMargin(200, 0), END_MARGIN_SECONDS)
    assert.equal(pauseMargin(200, 250), END_MARGIN_SECONDS)
})

test('с данными о переходе (fade.outStart): затухание и пауза приходятся до начала перехода', () => {
    // Песня 161,2 с, переход с 156,1 с: пауза за 5,1 + запас до конца, затухание две секунды перед паузой.
    const margin = pauseMargin(161.2, 156.1)

    assert.ok(Math.abs(margin - (161.2 - 156.1 + CROSSFADE_LEAD_SECONDS)) < 1e-9)
    assert.ok(Math.abs(fadeSpan(161.2, 156.1) - (margin + FADE_SECONDS)) < 1e-9)
    // Пауза строго раньше начала перехода.
    assert.ok(161.2 - margin < 156.1)
    // Переход почти в конце: пауза всё равно раньше его начала на запас CROSSFADE_LEAD_SECONDS (Яндекс переключается раньше outStart).
    assert.ok(Math.abs(pauseMargin(200, 199.9) - (0.1 + CROSSFADE_LEAD_SECONDS)) < 1e-9)
    // Странные данные (переход в самом начале) не растягивают паузу дальше трети песни.
    assert.equal(pauseMargin(90, 1), 30)
})

test('громкость падает плавно и не растёт к концу песни', () => {
    const span = fadeSpan(300, 296)
    const margin = pauseMargin(300, 296)

    assert.equal(fadeFactor(span + 5, span, margin), 1)
    assert.equal(fadeFactor(margin, span, margin), 0)

    let previous = 1

    for (let remaining = span; remaining >= 0; remaining -= 0.1) {
        const factor = fadeFactor(remaining, span, margin)

        assert.ok(factor <= previous + 1e-9)
        assert.ok(previous - factor < 0.08, `скачок громкости слишком резкий: ${previous - factor}`)
        previous = factor
    }
})
