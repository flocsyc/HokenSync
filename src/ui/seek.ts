import { getProgressSeconds, setProgress } from '../pulsesync'
import { getHokenSettings } from '../hoken-settings'
import { uiState } from './state'

const HOLD_DELAY_MS = 350
// Разгон при удержании: скорость нарастает плавно, а не прыжком.
const RAMP_MS = 450
// Как часто позиция уходит в плеер во время удержания (чаще — плавнее звук, но больше нагрузки на плеер).
const SEND_EVERY_MS = 50
const BASE_SPEED = 6
const DOUBLING_SEC = 1.5
const MAX_SPEED = 150
const REUSE_POSITION_MS = 400
// После отпускания клавиши интерфейс ещё чуть-чуть показывает позицию перемотки, пока плеер догоняет.
const SHOW_AFTER_MS = 500

let direction: -1 | 1 | 0 = 0
let heldSince = 0
let position = 0
let lastSeekAt = 0
let lastFrameAt = 0
let lastSentAt = 0
let shownUntil = 0
let frame = 0

function clampPosition(value: number): number {
    const duration = uiState.currentTrack?.duration
    const max = typeof duration === 'number' && duration > 1 ? duration - 0.5 : Number.POSITIVE_INFINITY

    return Math.min(Math.max(0, value), max)
}

function send(value: number): void {
    lastSentAt = performance.now()
    lastSeekAt = Date.now()
    setProgress(value)
}

function seekTo(value: number): void {
    position = clampPosition(value)
    shownUntil = performance.now() + SHOW_AFTER_MS
    send(position)
}

// Позиция, до которой сейчас идёт перемотка: время и полоса показывают её каждый кадр, не дожидаясь, пока плеер обновится.
export function getSeekPosition(): number | null {
    return direction !== 0 || performance.now() < shownUntil ? position : null
}

function endSeek(sendFinal: boolean): void {
    const wasSeeking = direction !== 0

    direction = 0

    if (frame) {
        window.cancelAnimationFrame(frame)
        frame = 0
    }

    // Точное место отпускания: последняя отправленная позиция могла отстать на кадр-два.
    if (wasSeeking && sendFinal) send(position)
}

function step(now: number): void {
    frame = 0

    // Окно закрыли или ушли с экрана разметки: просто выходим, позицию плееру не трогаем (её вернёт закрытие окна).
    if (!direction || uiState.currentMode !== 'sync') {
        endSeek(false)
        return
    }

    const seconds = Math.min(0.1, (now - lastFrameAt) / 1000)
    const heldMs = now - heldSince - HOLD_DELAY_MS

    lastFrameAt = now

    if (heldMs > 0) {
        // Скорость растёт по геометрической прогрессии (каждые DOUBLING_SEC секунд удваивается) и плавно набирается с нуля.
        const ramp = Math.min(1, heldMs / RAMP_MS)
        const eased = ramp * ramp * (3 - 2 * ramp)
        const speed = Math.min(MAX_SPEED, BASE_SPEED * Math.pow(2, heldMs / 1000 / DOUBLING_SEC)) * eased

        position = clampPosition(position + direction * speed * seconds)
        shownUntil = now + SHOW_AFTER_MS

        if (now - lastSentAt >= SEND_EVERY_MS) send(position)
    }

    frame = window.requestAnimationFrame(step)
}

// Нажатие: сразу сдвиг на шаг из настроек; если клавишу держат, дальше плавная перемотка с ускорением.
export function startSeek(next: -1 | 1): void {
    endSeek(true)

    direction = next
    heldSince = performance.now()
    lastFrameAt = heldSince

    // Быстрые повторные нажатия считаем от последней отправленной позиции: плеер мог не успеть её обновить.
    const base = Date.now() - lastSeekAt < REUSE_POSITION_MS ? position : getProgressSeconds() ?? 0

    seekTo(base + next * getHokenSettings().seekStepSync)
    frame = window.requestAnimationFrame(step)
}

export function stopSeek(): void {
    endSeek(true)
}
