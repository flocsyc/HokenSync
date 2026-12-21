import { t, tLabel } from '../i18n'
import { saveCurrentDraft, saveCurrentLyrics } from './editor'
import { uiState } from './state'
import { showToast } from './toast'

export function countTextLines(): number {
    return uiState.syncLines.filter((line) => !line.isBreak).length
}

// Номер строки текста (без проигрышей) по её месту в списке.
export function textOrdinal(index: number): number {
    return uiState.syncLines.slice(0, Math.max(0, index)).filter((line) => !line.isBreak).length
}

// false — записать не удалось (уведомление об ошибке уже показано).
function persist(): boolean {
    if (uiState.currentMode === 'resync' || uiState.currentMode === 'resync-review') {
        return saveCurrentLyrics()
    }

    // В проверке «позиция» черновика — конец списка, иначе черновик откроется в разметке.
    uiState.syncIndex = uiState.syncLines.length
    return saveCurrentDraft()
}

export function renameLine(index: number, text: string): boolean {
    const line = uiState.syncLines[index]
    const value = text.trim()

    if (!line || line.isBreak) return false

    if (!value) {
        showToast('Строка не может быть пустой', 'warning', 'Введи текст строки или нажми Esc.')
        return false
    }

    if (value === line.text) return true

    line.text = value
    if (persist()) showToast('Изменение сохранено', 'info', 'Текст строки обновлён.')

    return true
}

// Новая строка получает время посередине между соседями; точнее его можно поправить на экране проверки.
// index = -1 вставляет строку в самое начало.
export function insertLineAfter(index: number, text: string): number {
    const lines = uiState.syncLines
    const previous = index < 0 ? { time: 0, isBreak: false } : lines[index]
    const value = text.trim()

    if (!previous || previous.isBreak || previous.time === null) return -1

    if (!value) {
        showToast('Строка не может быть пустой', 'warning', 'Введи текст строки или нажми Esc.')
        return -1
    }

    let nextTime: number | null = null

    for (let i = index + 1; i < lines.length; i += 1) {
        if (lines[i].time !== null) {
            nextTime = lines[i].time
            break
        }
    }

    const duration = uiState.currentTrack?.duration
    let time: number

    if (nextTime !== null) {
        time = previous.time + (nextTime - previous.time) / 2
    } else {
        const room = typeof duration === 'number' && duration > previous.time ? duration - previous.time : 4
        time = previous.time + Math.min(2, room / 2)
    }

    // Метки, стоявшие перед следующей строкой, остаются при ней: сдвигаем их номера.
    const ordinal = index < 0 ? 0 : textOrdinal(index) + 1
    const shiftFrom = index < 0 ? ordinal + 1 : ordinal

    uiState.sections.forEach((mark) => {
        if (mark.before >= shiftFrom) mark.before += 1
    })

    lines.splice(index + 1, 0, { text: value, time })
    if (persist()) showToast('Строка добавлена', 'success', 'Теперь поправь её таймкод.')

    return index + 1
}

export function removeLine(index: number): boolean {
    const lines = uiState.syncLines
    const line = lines[index]

    if (!line || line.isBreak) return false

    if (countTextLines() <= 1) {
        showToast('Строку удалить нельзя', 'warning', 'В тексте должна остаться хотя бы одна строка.')
        return false
    }

    const ordinal = textOrdinal(index)

    uiState.sections.forEach((mark) => {
        if (mark.before > ordinal) mark.before -= 1
    })

    lines.splice(index, 1)
    if (persist()) showToast('Строка удалена', 'delete', 'Таймкоды остальных строк не изменились.')

    return true
}

function labelWithNumber(baseLabel: string, ignorePosition = -1): string {
    if (baseLabel !== 'Куплет') return baseLabel

    const verses = uiState.sections.filter((mark, position) => position !== ignorePosition && /^Куплет/i.test(mark.label)).length

    return `Куплет ${verses + 1}`
}

// Метка ставится ПЕРЕД выбранной строкой (прямо над ней, под уже стоящими там метками).
export function insertSectionBefore(index: number, baseLabel: string): void {
    const ordinal = textOrdinal(index)
    const label = labelWithNumber(baseLabel)

    let position = uiState.sections.length

    for (let i = uiState.sections.length - 1; i >= 0; i -= 1) {
        if (uiState.sections[i].before <= ordinal) break

        position = i
    }

    uiState.sections.splice(position, 0, { before: ordinal, label })

    persist()
    showToast('Метка добавлена', 'success', t('{label}. В LRC она не попадает.', { label: tLabel(label) }))
}

export function replaceSection(position: number, baseLabel: string): void {
    const mark = uiState.sections[position]

    if (!mark) return

    const label = labelWithNumber(baseLabel, position)

    if (label === mark.label) return

    mark.label = label

    persist()
    showToast('Метка изменена', 'info', tLabel(label))
}

export function removeSectionAt(position: number): void {
    const mark = uiState.sections[position]

    if (!mark) return

    uiState.sections.splice(position, 1)
    persist()
    showToast('Метка удалена', 'delete', tLabel(mark.label))
}

export function createLineInput(
    initial: string,
    placeholder: string,
    onCommit: (text: string) => void,
    onCancel: () => void,
): HTMLInputElement {
    const input = document.createElement('input')
    let finished = false

    input.type = 'text'
    input.className = 'hokensync-line-input'
    input.value = initial
    input.placeholder = placeholder
    input.autocomplete = 'off'
    input.spellcheck = false

    const finish = (commit: boolean): void => {
        if (finished) return

        finished = true

        if (commit) onCommit(input.value)
        else onCancel()
    }

    input.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') {
            event.preventDefault()
            finish(true)
        } else if (event.key === 'Escape') {
            event.preventDefault()
            finish(false)
        }
    })

    input.addEventListener('blur', () => finish(false))

    return input
}
