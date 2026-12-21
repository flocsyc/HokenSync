import type { LyricsLine } from './lyrics'
import { getProgressSeconds, setProgress } from './pulsesync'

export const NORMAL_ADJUSTMENT_SEC = 0.10
export const FINE_ADJUSTMENT_SEC = 0.05
export const PREVIEW_CONTEXT_SEC = 0.30
export const PREVIEW_GAP_SEC = 0.10

// Сдвигает время строки. Строку текста можно провести через проигрыш (например, новую строку, вставленную перед проигрышем, но
// звучащую после него): проигрыш остаётся на месте, строка оказывается по другую сторону. Через маркер конца последней строки
// строка не проходит. Возвращает номер строки в списке после сдвига (он меняется, если строка прошла через проигрыш).
export function adjustLineTime(lines: LyricsLine[], index: number, delta: number): number {
    const line = lines[index]
    if (!line || line.time === null) return index

    let newTime = Math.max(0, line.time + delta)
    let position = index

    if (!line.isBreak) {
        const endMarker = getEndMarkerIndex(lines)

        for (let guard = 0; guard < 4; guard += 1) {
            const ahead = lines[position + 1]
            const behind = lines[position - 1]

            if (delta > 0 && ahead?.isBreak && typeof ahead.time === 'number' && newTime >= ahead.time && position + 1 !== endMarker) {
                lines[position] = ahead
                lines[position + 1] = line
                position += 1
            } else if (delta < 0 && behind?.isBreak && typeof behind.time === 'number' && newTime <= behind.time) {
                lines[position] = behind
                lines[position - 1] = line
                position -= 1
            } else {
                break
            }
        }
    }

    const previous = lines[position - 1]
    const next = lines[position + 1]

    if (typeof previous?.time === 'number' && newTime <= previous.time) {
        newTime = previous.time + 0.01
    }

    if (typeof next?.time === 'number' && newTime >= next.time) {
        newTime = next.time - 0.01
    }

    line.time = Math.max(0, newTime)

    return position
}

// Сдвигает все таймкоды (строки, проигрыши и конец последней строки) на delta секунд.
// false — сдвиг невозможен: самый ранний таймкод ушёл бы раньше начала трека.
export function shiftAllTimes(lines: LyricsLine[], delta: number): boolean {
    const times = lines.map((line) => line.time).filter((time): time is number => typeof time === 'number')

    if (!times.length || !Number.isFinite(delta)) return false
    if (Math.min(...times) + delta < -0.0001) return false

    for (const line of lines) {
        if (typeof line.time === 'number') {
            line.time = Math.max(0, Math.round((line.time + delta) * 100) / 100)
        }
    }

    return true
}

export function skipBackward(seconds: number): void {
    const current = getProgressSeconds() ?? 0
    setProgress(Math.max(0, current - seconds))
}

export function skipForward(seconds: number): void {
    const current = getProgressSeconds() ?? 0
    setProgress(current + seconds)
}

export function calculatePreviewEnd(lines: LyricsLine[], index: number, duration?: number): number {
    const line = lines[index]

    if (!line || line.time === null) return 0

    const nextTime = lines[index + 1]?.time
    const trackEnd =
        typeof duration === 'number' && duration > 0
            ? duration
            : Number.POSITIVE_INFINITY

    const nextEnd =
        typeof nextTime === 'number'
            ? nextTime - PREVIEW_GAP_SEC
            : trackEnd

    return Math.max(
        line.time + 0.05,
        Math.min(nextEnd, trackEnd),
    )
}

export function retakeLastLine(
    lines: LyricsLine[],
    currentIndex: number,
): { index: number; position: number } | null {
    if (currentIndex <= 0) return null

    let index = currentIndex - 1

    while (index >= 0 && lines[index]?.isBreak) {
        index -= 1
    }

    if (index < 0 || !lines[index]) return null

    const oldTime = lines[index].time ?? null
    lines[index].time = null

    // Проигрыши, поставленные после этой строки, больше не актуальны: её время изменится.
    lines.splice(index + 1, Math.max(0, currentIndex - index - 1))

    return {
        index,
        position: Math.max(0, (oldTime ?? getProgressSeconds() ?? 0) - PREVIEW_CONTEXT_SEC),
    }
}

export function getNextTextLineIndex(lines: LyricsLine[], index: number): number {
    for (let i = index + 1; i < lines.length; i += 1) {
        if (!lines[i]?.isBreak && lines[i]?.time !== null) return i
    }

    return -1
}

export function getPreviousTextLineIndex(lines: LyricsLine[], index: number): number {
    for (let i = index - 1; i >= 0; i -= 1) {
        if (!lines[i]?.isBreak && lines[i]?.time !== null) return i
    }

    return -1
}

export function getBreakAfterLineIndex(lines: LyricsLine[], textIndex: number): number {
    const nextTextIndex = getNextTextLineIndex(lines, textIndex)

    for (let i = textIndex + 1; i < (nextTextIndex >= 0 ? nextTextIndex : lines.length); i += 1) {
        if (lines[i]?.isBreak) return i
    }

    return -1
}

export function getBreakRange(
    lines: LyricsLine[],
    textIndex: number,
    duration?: number,
): { min: number; max: number } | null {
    const line = lines[textIndex]

    if (!line || line.isBreak || line.time === null) return null

    const nextTextIndex = getNextTextLineIndex(lines, textIndex)
    const nextTime = nextTextIndex >= 0 ? lines[nextTextIndex]?.time : null
    const trackEnd =
        typeof duration === 'number' && duration > 0
            ? duration
            : Number.POSITIVE_INFINITY

    return {
        min: line.time,
        max: typeof nextTime === 'number' ? nextTime : trackEnd,
    }
}

export function setBreakAfterLine(
    lines: LyricsLine[],
    textIndex: number,
    position: number,
): number | null {
    const range = getBreakRange(lines, textIndex)

    if (!range || position <= range.min || position >= range.max) return null

    const existingIndex = getBreakAfterLineIndex(lines, textIndex)

    if (existingIndex >= 0) {
        lines[existingIndex].time = position
        return existingIndex
    }

    const marker: LyricsLine = {
        text: '',
        time: position,
        isBreak: true,
    }

    const nextTextIndex = getNextTextLineIndex(lines, textIndex)
    const insertIndex = nextTextIndex >= 0 ? nextTextIndex : lines.length
    lines.splice(insertIndex, 0, marker)
    return insertIndex
}

export function removeBreakMarker(lines: LyricsLine[], index: number): boolean {
    if (!lines[index]?.isBreak) return false

    lines.splice(index, 1)
    return true
}

export const END_DEFAULT_OFFSET_SEC = 3

export function getLastTextLineIndex(lines: LyricsLine[]): number {
    for (let i = lines.length - 1; i >= 0; i -= 1) {
        if (!lines[i]?.isBreak && lines[i]?.time !== null) return i
    }

    return -1
}

// Конец последней строки хранится как маркер сразу после неё.
// Формат LRC и подстановка в Яндекс остаются прежними, но для пользователя это не «проигрыш».
export function getEndMarkerIndex(lines: LyricsLine[]): number {
    const last = getLastTextLineIndex(lines)

    return last < 0 ? -1 : getBreakAfterLineIndex(lines, last)
}

export function ensureEndMarker(
    lines: LyricsLine[],
    position: number | null,
    duration?: number,
): number {
    const last = getLastTextLineIndex(lines)

    if (last < 0) return -1

    const existing = getBreakAfterLineIndex(lines, last)

    if (existing >= 0) return existing

    const start = lines[last].time ?? 0

    let time =
        position !== null && position > start + 1
            ? position
            : start + END_DEFAULT_OFFSET_SEC

    if (typeof duration === 'number' && duration > 0) {
        time = Math.min(time, duration)
    }

    time = Math.max(time, start + 0.05)

    lines.splice(last + 1, 0, { text: '', time, isBreak: true })

    return last + 1
}

// Трек дошёл до конца и из-за повтора начался заново.
export function trackJustRestarted(
    previous: number | null,
    current: number | null,
    duration?: number,
): boolean {
    if (previous === null || current === null) return false
    if (typeof duration !== 'number' || duration <= 0) return false

    return previous >= duration - 2 && current <= 2 && current < previous
}