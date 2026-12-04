import {
    getProgressSeconds,
    isPlaying,
    pause,
    play,
    setProgress,
} from '../pulsesync'
import {
    adjustLineTime,
    calculatePreviewEnd,
    ensureEndMarker,
    FINE_ADJUSTMENT_SEC,
    getEndMarkerIndex,
    getLastTextLineIndex,
    getNextTextLineIndex,
    getPreviousTextLineIndex,
    NORMAL_ADJUSTMENT_SEC,
    PREVIEW_CONTEXT_SEC,
    trackJustRestarted,
} from '../sync'
import { formatTime } from '../lyrics'
import { createButton, setContent } from './common'
import { clearPreviewTimers, uiState } from './state'
import { finishLyrics, saveCurrentDraft, saveCurrentLyrics } from './editor'
import { showDeleteConfirm } from './confirm-dialog'
import { createLineInput, insertLineAfter, removeLine, renameLine } from './line-edit'
import { ICONS } from './icons'
import { showToast } from './toast'

import { t } from '../i18n'

// Конец последней строки проверяется по последним секундам перед ним.
const END_PREVIEW_SEC = 4
// Ползунок времени охватывает ±15 с вокруг таймкода строки; крупные шаги — кнопками.
const SLIDER_RANGE_SEC = 15
const COARSE_STEPS = [-10, -5, -1, 1, 5, 10]
// Последний шаг проверки («39 / 39»): момент, когда последняя строка заканчивается и подсветка гаснет.
function isEndStep(): boolean {
    const index = uiState.reviewIndex

    return Boolean(uiState.syncLines[index]?.isBreak) && index === getEndMarkerIndex(uiState.syncLines)
}

// Правка текста строки прямо на экране проверки: изменить, вставить после, удалить.
function beginReviewEdit(mode: 'rename' | 'insert'): void {
    const textElement = document.getElementById('hokensync-review-text')
    const index = uiState.reviewIndex
    const line = uiState.syncLines[index]
    const isResync = uiState.currentMode === 'resync-review'

    if (!textElement || !line || line.isBreak) return

    // Музыку не трогаем: правка текста не должна менять её состояние.
    const input = createLineInput(
        mode === 'rename' ? line.text : '',
        mode === 'rename' ? t('Текст строки') : t('Текст новой строки, Enter — добавить'),
        (value) => {
            if (mode === 'rename') {
                renameLine(index, value)
                renderReviewScreen(isResync)
                return
            }

            const created = insertLineAfter(index, value)

            if (created >= 0) uiState.reviewIndex = created

            renderReviewScreen(isResync)

            // У новой строки время «посередине»: сразу проигрываем фрагмент, чтобы поправить его на слух.
            if (created >= 0) startReviewPreview()
        },
        () => renderReviewScreen(isResync),
    )

    input.classList.add('hokensync-review-input')
    textElement.replaceChildren(input)
    input.focus()
    input.select()
}

function confirmDeleteReviewLine(): void {
    const index = uiState.reviewIndex
    const line = uiState.syncLines[index]
    const isResync = uiState.currentMode === 'resync-review'

    if (!line || line.isBreak) return

    showDeleteConfirm(
        () => {
            if (!removeLine(index)) return

            let next = getNextTextLineIndex(uiState.syncLines, index - 1)

            if (next < 0) next = getPreviousTextLineIndex(uiState.syncLines, index)

            uiState.reviewIndex = Math.max(0, next)
            renderReviewScreen(isResync)
            startReviewPreview()
        },
        {
            title: t('Удалить строку?'),
            descriptionBefore: t('Строка '),
            highlightedText: `«${line.text}»`,
            descriptionAfter: t(' будет удалена из текста.'),
            icon: '🥺',
        },
    )
}

// Песня заканчивается почти вместе с последней строкой: конец строки не нужен, маркер убираем.
function skipEndStep(isResync: boolean): void {
    const index = uiState.reviewIndex

    if (!isEndStep()) return

    stopReviewPreview()
    uiState.syncLines.splice(index, 1)
    uiState.reviewIndex = Math.max(0, getLastTextLineIndex(uiState.syncLines))

    if (isResync) {
        if (saveCurrentLyrics()) showToast('Конец строки убран', 'delete', t('Подсветка последней строки продлится до конца песни.'))
        uiState.navigation.showResyncList()
        return
    }

    finishLyrics()
}

function openEndStep(): void {
    const index = ensureEndMarker(
        uiState.syncLines,
        getProgressSeconds(),
        uiState.currentTrack?.duration,
    )

    if (index < 0) {
        stopReviewPreview()
        finishLyrics()
        return
    }

    uiState.reviewIndex = index
    saveCurrentDraft()
    renderReviewScreen()
    startReviewPreview()
}

export function stopReviewPreview(): void {
    clearPreviewTimers()
    pause()
    uiState.previewPlaying = false
    updatePreviewButtons()
}

export function startReviewPreview(): void {
    uiState.playbackControlActive = true
    clearPreviewTimers()

    const line = uiState.syncLines[uiState.reviewIndex]

    if (!line || line.time === null) {
        stopReviewPreview()
        return
    }

    const runId = uiState.previewRunId
    const duration = uiState.currentTrack?.duration
    let start: number
    let end: number

    if (isEndStep()) {
        const lastIndex = getLastTextLineIndex(uiState.syncLines)
        const lastStart = lastIndex >= 0 ? uiState.syncLines[lastIndex].time ?? 0 : 0
        const trackEnd = typeof duration === 'number' && duration > 0 ? duration : Number.POSITIVE_INFINITY

        // Повтор: последние секунды перед выбранным концом (но не раньше начала последней строки). Подсветка гаснет там, где он заканчивается.
        const chosenEnd = Math.max(Math.max(0, lastStart) + 0.3, Math.min(line.time, trackEnd))

        end = chosenEnd
        start = Math.max(0, lastStart, chosenEnd - END_PREVIEW_SEC)
    } else {
        start = Math.max(0, line.time - PREVIEW_CONTEXT_SEC)
        end = calculatePreviewEnd(uiState.syncLines, uiState.reviewIndex, duration)
    }

    uiState.previewPlaying = false
    updatePreviewButtons()

    setProgress(start)

    if (!isPlaying()) {
        try {
            const res = play() as unknown

            if (res && typeof (res as Promise<void>).then === 'function') {
                (res as Promise<void>)
                    .then(() => {
                        if (runId !== uiState.previewRunId) pause()
                    })
                    .catch((err: unknown) => {
                        if (runId !== uiState.previewRunId) return

                        const isAbort = err instanceof Error && err.name === 'AbortError'
                        if (!isAbort) stopReviewPreview()
                    })
            }
        } catch (err: unknown) {
            if (runId === uiState.previewRunId) {
                const isAbort = err instanceof Error && err.name === 'AbortError'
                if (!isAbort) stopReviewPreview()
            }
        }
    }

    window.setTimeout(() => {
        if (runId !== uiState.previewRunId) return
        initPreviewWatch(runId, start, end)
    }, 50)
}

// Слежение за повтором идёт на таймере, а не на requestAnimationFrame: в свёрнутом окне кадры не приходят, и повтор
// не останавливался в нужный момент, а обрывался только при возвращении в Яндекс Музыку.
const WATCH_EVERY_MS = 100

function initPreviewWatch(runId: number, start: number, end: number): void {
    const startTimeMs = Date.now()
    const startTimeoutMs = 2000
    const duration = uiState.currentTrack?.duration
    const endsAtTrackEnd = typeof duration === 'number' && duration > 0 && end >= duration - 0.05
    let hasRewound = false
    let lastPosition: number | null = null
    let endedSince = 0

    const watch = () => {
        if (runId !== uiState.previewRunId) return

        const current = getProgressSeconds()
        const playingNow = isPlaying()

        // Трек дошёл до конца и из-за повтора начался заново: ставим на паузу, а не даём играть дальше.
        if (trackJustRestarted(lastPosition, current, duration)) {
            lastPosition = current
            stopReviewPreview()
            return
        }

        lastPosition = current

        const atTrackEnd =
            typeof duration === 'number' &&
            duration > 0 &&
            typeof current === 'number' &&
            current >= duration - 1.5

        if (playingNow) {
            endedSince = 0

            if (!uiState.previewPlaying) {
                uiState.previewPlaying = true
                updatePreviewButtons()
            }
        } else if (uiState.previewPlaying && typeof current === 'number') {
            if (!atTrackEnd) {
                stopReviewPreview()
                return
            }

            // Трек закончился. Ждём, не перезапустит ли его повтор (тогда он тут же встанет на паузу).
            if (!endedSince) endedSince = Date.now()

            if (Date.now() - endedSince > 1500) {
                stopReviewPreview()
                return
            }
        }

        if (
            !uiState.previewPlaying &&
            Date.now() - startTimeMs > startTimeoutMs
        ) {
            uiState.previewPlaying = false
            updatePreviewButtons()
            uiState.previewWatchTimer = null
            return
        }

        if (typeof current === 'number') {
            if (!hasRewound) {
                const isNearStart = Math.abs(current - start) < 0.8
                const isBeforeEnd = current < end - 0.05
                const timePassed = Date.now() - startTimeMs > 300

                if (isNearStart || isBeforeEnd || timePassed) {
                    hasRewound = true
                }
            }

            if (
                uiState.previewPlaying &&
                hasRewound &&
                !endsAtTrackEnd &&
                current >= end - 0.02
            ) {
                stopReviewPreview()
                return
            }
        }

        updatePreviewButtons()
        uiState.previewWatchTimer = window.setTimeout(watch, WATCH_EVERY_MS)
    }

    uiState.previewWatchTimer = window.setTimeout(watch, WATCH_EVERY_MS)
}

export function acceptReviewLine(): void {
    if (uiState.currentMode === 'resync-review') {
        const line = uiState.syncLines[uiState.reviewIndex]
        const endStep = isEndStep()

        // Следующая строка с текстом (проигрыши пропускаются). У конца последней строки следующей нет.
        const nextIndex = endStep ? -1 : getNextTextLineIndex(uiState.syncLines, uiState.reviewIndex)

        // Идём дальше: музыку не останавливаем, как при обычной проверке. Иначе остановка нужна, мы возвращаемся к списку.
        if (nextIndex >= 0) clearPreviewTimers()
        else stopReviewPreview()

        const persisted = saveCurrentLyrics()
        reviewSnapshot = null

        if (persisted) showToast(
            t('Изменение сохранено'),
            'info',
            line?.time !== null && line?.time !== undefined
                ? (endStep ? t('Новый конец: {time}', { time: formatTime(line.time) }) : t('Новый таймкод: {time}', { time: formatTime(line.time) }))
                : undefined,
        )

        if (nextIndex >= 0) {
            uiState.reviewIndex = nextIndex
            rememberReviewLine()
            renderReviewScreen(true)
            startReviewPreview()
            return
        }

        uiState.navigation.showResyncList()
        return
    }

    if (isEndStep()) {
        stopReviewPreview()
        finishLyrics()
        return
    }

    const nextReviewIndex = getNextTextLineIndex(
        uiState.syncLines,
        uiState.reviewIndex,
    )

    if (nextReviewIndex < 0) {
        // Последняя строка проверена: остаётся указать, где она заканчивается.
        clearPreviewTimers()
        openEndStep()
        return
    }

    clearPreviewTimers()

    uiState.reviewIndex = nextReviewIndex
    saveCurrentDraft()
    renderReviewScreen()
    startReviewPreview()
}

// Время строки на момент, когда её открыли в правке: «К списку» и ESC возвращают его, «Применить» принимает новое.
let reviewSnapshot: { index: number; time: number | null } | null = null

export function rememberReviewLine(): void {
    const line = uiState.syncLines[uiState.reviewIndex]

    reviewSnapshot = line ? { index: uiState.reviewIndex, time: line.time } : null
}

// Отменяет неприменённое изменение времени открытой строки.
export function discardReviewChanges(): void {
    const snapshot = reviewSnapshot

    reviewSnapshot = null

    // Строка могла смениться: тогда запомненное время относится не к ней, и трогать нечего.
    if (!snapshot || snapshot.index !== uiState.reviewIndex) return

    const line = uiState.syncLines[snapshot.index]

    if (!line || line.time === snapshot.time) return

    line.time = snapshot.time
}

function updateReviewTimeLabel(): void {
    const timeEl = document.getElementById('hokensync-review-time')
    const currentLine = uiState.syncLines[uiState.reviewIndex]

    if (timeEl && currentLine?.time !== null && currentLine?.time !== undefined) {
        timeEl.textContent = t(isEndStep() ? t('Конец: {time}') : t('Таймкод: {time}'), { time: formatTime(currentLine.time) })
    }
}

// Ползунок времени строки: тянешь в пределах ±15 с, не выходя за соседние строки. Отпустил — играет фрагмент.
// Оформление то же, что у полосы перемотки на экране разметки; чёрточки показывают соседние таймкоды.
function createTimeSlider(isResync: boolean): HTMLDivElement | null {
    const index = uiState.reviewIndex
    const line = uiState.syncLines[index]

    if (!line || line.time === null) return null

    const duration = uiState.currentTrack?.duration
    const min = Math.max(0, line.time - SLIDER_RANGE_SEC)
    const upper = line.time + SLIDER_RANGE_SEC
    const max = typeof duration === 'number' && duration > 0 ? Math.max(min + 1, Math.min(duration, upper)) : upper

    const wrap = document.createElement('div')
    const track = document.createElement('div')
    const input = document.createElement('input')
    const marks = document.createElement('div')
    const label = document.createElement('span')

    wrap.id = 'hokensync-seekbar'
    track.className = 'hokensync-seek-track'
    marks.className = 'hokensync-seek-marks'
    label.className = 'hokensync-seek-total'

    input.type = 'range'
    input.min = String(min)
    input.max = String(max)
    input.step = '0.05'
    input.value = String(line.time)
    input.setAttribute('aria-label', t('Сдвиг таймкода'))

    const refresh = (): void => {
        const value = Number(input.value)

        input.style.setProperty('--seek-progress', `${((value - min) / (max - min)) * 100}%`)
        label.textContent = formatTime(value)
    }

    for (const neighbour of [uiState.syncLines[index - 1], uiState.syncLines[index + 1]]) {
        if (typeof neighbour?.time !== 'number' || neighbour.time < min || neighbour.time > max) continue

        const mark = document.createElement('span')

        mark.className = neighbour.isBreak ? 'hokensync-seek-mark break' : 'hokensync-seek-mark'
        mark.style.left = `${((neighbour.time - min) / (max - min)) * 100}%`
        marks.appendChild(mark)
    }

    input.addEventListener('pointerdown', () => {
        window.addEventListener('pointerup', () => input.blur(), { once: true })
    })

    // Строка может пройти через проигрыш и сменить место в списке: держим её текущий номер.
    let lineIndex = index
    let crossed = false

    input.addEventListener('input', () => {
        const current = uiState.syncLines[lineIndex]

        if (!current || current.time === null) return

        lineIndex = adjustLineTime(uiState.syncLines, lineIndex, Number(input.value) - current.time)

        if (lineIndex !== uiState.reviewIndex) {
            uiState.reviewIndex = lineIndex
            crossed = true
        }

        // Дальше соседней строки время не уходит: ползунок возвращаем на допустимое место.
        if (current.time !== null && Math.abs(current.time - Number(input.value)) > 0.001) input.value = String(current.time)

        refresh()
        updateReviewTimeLabel()
    })

    input.addEventListener('change', () => {
        if (!isResync) saveCurrentDraft()

        // После прохода через проигрыш чёрточки соседей на ползунке устарели: строим его заново.
        if (crossed) {
            const rebuilt = createTimeSlider(isResync)

            if (rebuilt) document.getElementById('hokensync-seekbar')?.replaceWith(rebuilt)
        }

        startReviewPreview()
    })

    refresh()
    track.appendChild(input)
    track.appendChild(marks)
    wrap.appendChild(track)
    wrap.appendChild(label)

    return wrap
}

// Крупные шаги времени: на 1, 5 и 10 секунд, чтобы не нажимать «−0.10» десятки раз.
function createCoarseRow(isResync: boolean): HTMLDivElement {
    const row = document.createElement('div')

    row.id = 'hokensync-coarse-row'

    for (const step of COARSE_STEPS) {
        row.appendChild(
            createButton(`${step > 0 ? '+' : '−'}${Math.abs(step)} ${t('с')}`, () => adjustReviewTime(step, isResync)),
        )
    }

    return row
}

export function adjustReviewTime(delta: number, isResync: boolean): void {
    uiState.reviewIndex = adjustLineTime(uiState.syncLines, uiState.reviewIndex, delta)

    if (!isResync) saveCurrentDraft()

    updateReviewTimeLabel()

    // Ползунок заново встаёт вокруг нового времени (окно ±15 с едет вместе со строкой).
    const slider = createTimeSlider(isResync)
    const old = document.getElementById('hokensync-seekbar')

    if (slider) old?.replaceWith(slider)

    startReviewPreview()
}

function normalizeReviewIndex(): void {
    if (isEndStep()) return

    if (
        !uiState.syncLines[uiState.reviewIndex]?.isBreak &&
        uiState.syncLines[uiState.reviewIndex]?.time !== null
    ) {
        return
    }

    const next = getNextTextLineIndex(uiState.syncLines, uiState.reviewIndex - 1)
    uiState.reviewIndex = next >= 0 ? next : 0
}

function getReviewPosition(): { current: number; total: number } {
    const textIndexes = uiState.syncLines
        .map((line, index) => (!line.isBreak && line.time !== null ? index : -1))
        .filter((index) => index >= 0)

    // Последний шаг — конец последней строки, поэтому в счётчике он учитывается.
    const total = textIndexes.length + 1

    if (isEndStep()) return { current: total, total }

    const current = Math.max(0, textIndexes.indexOf(uiState.reviewIndex))

    return {
        current: current + 1,
        total,
    }
}


export function goToPreviousReviewLine(isResync = uiState.currentMode === 'resync-review'): void {
    const previousReviewIndex = getPreviousTextLineIndex(
        uiState.syncLines,
        uiState.reviewIndex,
    )

    if (previousReviewIndex < 0) return

    clearPreviewTimers()

    // Правка строки не применена: к другой строке уходим без неё.
    if (isResync) discardReviewChanges()

    uiState.reviewIndex = previousReviewIndex

    if (isResync) rememberReviewLine()
    else saveCurrentDraft()

    renderReviewScreen(isResync)
    startReviewPreview()
}

export function renderReviewScreen(isResync = false): void {
    if (!uiState.content) return

    normalizeReviewIndex()
    uiState.currentMode = isResync ? 'resync-review' : 'review'
    setContent()

    const line = uiState.syncLines[uiState.reviewIndex]

    if (!line || line.time === null) {
        finishLyrics()
        return
    }

    const reviewLine = document.createElement('div')
    reviewLine.id = 'hokensync-review-line'

    const status = document.createElement('div')
    status.id = 'hokensync-review-status'
    const reviewPosition = getReviewPosition()
    status.textContent = t('Проверка {current} / {total}', { current: reviewPosition.current, total: reviewPosition.total })

    const endStep = isEndStep()
    const lastTextIndex = getLastTextLineIndex(uiState.syncLines)

    const reviewText = document.createElement('div')
    reviewText.id = 'hokensync-review-text'
    reviewText.textContent = endStep
        ? t('Конец последней строки')
        : line.isBreak ? t('••• Проигрыш •••') : line.text
    if (line.isBreak && !endStep) reviewText.style.opacity = '0.5'

    const reviewTime = document.createElement('div')
    reviewTime.id = 'hokensync-review-time'
    reviewTime.textContent = (endStep ? t('Конец: {time}', { time: formatTime(line.time) }) : t('Таймкод: {time}', { time: formatTime(line.time) }))

    reviewLine.appendChild(status)
    reviewLine.appendChild(reviewText)

    if (endStep && lastTextIndex >= 0) {
        const context = document.createElement('div')
        context.id = 'hokensync-review-context'
        context.textContent = uiState.syncLines[lastTextIndex].text
        reviewLine.appendChild(context)
    }

    reviewLine.appendChild(reviewTime)

    if (endStep) {
        const note = document.createElement('div')
        note.id = 'hokensync-review-note'
        note.textContent = t('Повтор играет последние 4 секунды перед выбранным концом. Выбери момент, когда последняя строка заканчивается: после него подсветка погаснет.')
        reviewLine.appendChild(note)
    } else {
        // Значки в углу карточки: не занимают места внизу, подписи появляются при наведении.
        const toolbar = document.createElement('div')
        toolbar.className = 'hokensync-review-toolbar'

        const makeTool = (className: string, icon: string, label: string, onClick: () => void): void => {
            const button = createButton('', onClick, `hokensync-tool-btn ${className}`)

            button.innerHTML = icon
            button.setAttribute('aria-label', label)
            toolbar.appendChild(button)
        }

        makeTool('hokensync-tool-edit', ICONS.pencil, t('Изменить текст строки'), () => beginReviewEdit('rename'))
        makeTool('hokensync-tool-insert', ICONS.rowPlus, t('Вставить строку после этой'), () => beginReviewEdit('insert'))
        makeTool('hokensync-tool-delete', ICONS.trash, t('Удалить строку'), confirmDeleteReviewLine)

        reviewLine.appendChild(toolbar)
    }

    const help = document.createElement('div')
    help.id = 'hokensync-review-help'
    help.textContent = isResync
        ? t('← / → ±0.10 с | Shift + ← / → ±0.05 с | Space – повторить | Enter – применить и к следующей строке | Backspace – к предыдущей строке | ESC – отменить и к списку')
        : (endStep ? t('← / → ±0.10 с | Shift + ← / → ±0.05 с | Space – повторить | Enter – готово | Backspace – к предыдущей строке | ESC – закрыть') : t('← / → ±0.10 с | Shift + ← / → ±0.05 с | Space – повторить | Enter – далее | Backspace – к предыдущей строке | ESC – закрыть'))

    const buttons = document.createElement('div')
    buttons.id = 'hokensync-buttons'

    const back = createButton('−0.10', () => adjustReviewTime(-NORMAL_ADJUSTMENT_SEC, isResync))
    const fineBack = createButton('−0.05', () => adjustReviewTime(-FINE_ADJUSTMENT_SEC, isResync))

    const repeat = createButton(
        t('▶ Повторить'),
        () => {
            if (uiState.previewPlaying) stopReviewPreview()
            else startReviewPreview()
        },
        'hokensync-preview-toggle',
    )
    repeat.dataset.previewButton = 'true'

    const fineForward = createButton('+0.05', () => adjustReviewTime(FINE_ADJUSTMENT_SEC, isResync))
    const forward = createButton('+0.10', () => adjustReviewTime(NORMAL_ADJUSTMENT_SEC, isResync))

    const backToPrevious = createButton(
        reviewPosition.current > 1
            ? t('← Назад к {current}/{total}', { current: reviewPosition.current - 1, total: reviewPosition.total })
            : t('← Назад'),
        () => goToPreviousReviewLine(isResync),
    )
    backToPrevious.disabled = reviewPosition.current <= 1

    const backToSync = createButton(
        t('↩ Вернуться к проставлению таймкодов'),
        () => uiState.navigation.returnToSyncEditing(),
    )
    backToSync.style.display = isResync ? 'none' : ''

    const accept = createButton(
        isResync ? t('Применить') : endStep ? t('Готово') : t('Далее'),
        acceptReviewLine,
        isResync ? 'primary hokensync-btn-apply' : 'primary',
    )

    const noEnd = createButton(t('Без конца строки'), () => skipEndStep(isResync))

    const cancel = createButton(
        isResync ? t('К списку') : t('Закрыть'),
        isResync
            ? () => {
                clearPreviewTimers()
                uiState.playbackControlActive = false
                if (isPlaying()) pause()
                discardReviewChanges()
                uiState.navigation.showResyncList()
            }
            : () => uiState.navigation.closeEditor(),
        'ml-auto',
    )

    buttons.appendChild(back)
    buttons.appendChild(fineBack)
    buttons.appendChild(repeat)
    buttons.appendChild(fineForward)
    buttons.appendChild(forward)

    buttons.appendChild(backToPrevious)
    buttons.appendChild(backToSync)
    if (endStep) buttons.appendChild(noEnd)
    buttons.appendChild(accept)
    buttons.appendChild(cancel)

    uiState.content.appendChild(reviewLine)

    const timeSlider = createTimeSlider(isResync)

    if (timeSlider) uiState.content.appendChild(timeSlider)

    uiState.content.appendChild(createCoarseRow(isResync))
    uiState.content.appendChild(help)
    uiState.content.appendChild(buttons)

    updatePreviewButtons()
}

export function updatePreviewButtons(): void {
    document
        .querySelectorAll<HTMLButtonElement>('[data-preview-button="true"]')
        .forEach((button) => {
            button.textContent = uiState.previewPlaying ? t('⏹ Стоп') : t('▶ Повторить')
            button.disabled = false
        })
}

