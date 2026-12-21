import { getProgressSeconds, isPlaying, pause, play, setProgress, togglePlayPause } from '../pulsesync'
import {
    getEndMarkerIndex,
    getLastTextLineIndex,
    getPreviousTextLineIndex,
    skipBackward,
    skipForward,
    retakeLastLine,
    trackJustRestarted,
} from '../sync'
import { formatTime, type LyricsLine, type SectionMark } from '../lyrics'
import { createButton, setContent } from './common'
import { uiState } from './state'
import { saveCurrentDraft } from './editor'
import { getSeekPosition } from './seek'
import { clearPreviewTimers } from './state'
import { showToast } from './toast'
import { getHokenSettings } from '../hoken-settings'
import { t } from '../i18n'

interface SyncLineSnapshot {
    centerY: number
    fontSize: number
    color: string
}

interface SyncSnapshot {
    lines: Map<number, SyncLineSnapshot>
}

const lineKeys = new WeakMap<LyricsLine, number>()
let nextLineKey = 1
let lastRenderedIndex = -1

function keyOf(line: LyricsLine): number {
    let key = lineKeys.get(line)

    if (!key) {
        key = nextLineKey
        nextLineKey += 1
        lineKeys.set(line, key)
    }

    return key
}

const SHIFT_MS = 340
const SHIFT_EASING = 'cubic-bezier(.16, 1, .3, 1)'

function captureSyncLines(): SyncSnapshot {
    const lines = new Map<number, SyncLineSnapshot>()

    uiState.content?.querySelectorAll<HTMLElement>('[data-line-key]').forEach((element) => {
        const key = Number(element.dataset.lineKey)

        if (!Number.isFinite(key)) return

        const rect = element.getBoundingClientRect()
        const style = getComputedStyle(element)

        lines.set(key, {
            centerY: rect.top + rect.height / 2,
            fontSize: Number.parseFloat(style.fontSize),
            color: style.color,
        })
    })

    return { lines }
}

function playSyncShift(before: SyncSnapshot, direction: number): void {
    if (!before.lines.size) return
    if (getHokenSettings().animationsOff || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return

    uiState.content?.querySelectorAll<HTMLElement>('[data-line-key]').forEach((element) => {
        const old = before.lines.get(Number(element.dataset.lineKey))
        const rect = element.getBoundingClientRect()
        const style = getComputedStyle(element)

        if (!old) {
            element.animate(
                [
                    { opacity: 0, transform: `translateY(${24 * direction}px)` },
                    { opacity: 1, transform: 'none' },
                ],
                { duration: SHIFT_MS, easing: SHIFT_EASING },
            )
            return
        }

        const shiftY = old.centerY - (rect.top + rect.height / 2)
        const scale = old.fontSize / (Number.parseFloat(style.fontSize) || old.fontSize)

        if (Math.abs(shiftY) < 1 && Math.abs(scale - 1) < 0.01) return

        element.animate(
            [
                { transform: `translateY(${shiftY}px) scale(${scale})`, color: old.color },
                { transform: 'none', color: style.color },
            ],
            { duration: SHIFT_MS, easing: SHIFT_EASING },
        )
    })
}

// При разметке показываем только строки текста: проигрыши и конец последней строки уже размечены.
function previousTextIndex(from: number): number {
    for (let i = from - 1; i >= 0; i -= 1) {
        if (!uiState.syncLines[i]?.isBreak) return i
    }

    return -1
}

function nextTextIndexes(from: number, count: number): number[] {
    const result: number[] = []

    for (let i = from + 1; i < uiState.syncLines.length && result.length < count; i += 1) {
        if (!uiState.syncLines[i]?.isBreak) result.push(i)
    }

    return result
}

function progressLabel(): string {
    const total = uiState.syncLines.filter((line) => !line.isBreak).length
    const done = uiState.syncLines.slice(0, uiState.syncIndex).filter((line) => !line.isBreak).length

    return `${Math.min(done + 1, total)} / ${total}`
}

export function startSynchronization(lines: string[], sections: SectionMark[] = []): void {
    if (!uiState.currentTrack) return

    clearSyncAnimation()
    uiState.playbackControlActive = true

    uiState.syncLines = lines.map((text) => ({ text, time: null }))
    uiState.sections = sections.map((mark) => ({ ...mark }))
    uiState.syncIndex = 0
    uiState.reviewIndex = 0
    uiState.reviewReturnIndex = 0
    uiState.reviewReturnTimes = new WeakMap()
    uiState.currentMode = 'sync'

    saveCurrentDraft()
    renderSyncScreen()

    // Песня всегда начинается с нуля и сразу играет: и если музыка шла, и если стояла на паузе.
    setProgress(0)
    play()
}

export function renderSyncScreen(): void {
    if (!uiState.content) return

    uiState.currentMode = 'sync'

    const before = captureSyncLines()
    const direction = uiState.syncIndex >= lastRenderedIndex ? 1 : -1
    lastRenderedIndex = uiState.syncIndex
    setContent()

    if (before.lines.size > 0) uiState.content.classList.add('hokensync-no-enter')

    const top = document.createElement('div')
    top.id = 'hokensync-sync-top'

    const currentTime = document.createElement('div')
    currentTime.id = 'hokensync-current-time'
    currentTime.textContent = formatTime(getProgressSeconds() ?? 0)

    const progress = document.createElement('div')
    progress.id = 'hokensync-progress'
    progress.textContent = progressLabel()

    top.appendChild(currentTime)
    top.appendChild(progress)

    const previous = document.createElement('div')
    previous.id = 'hokensync-previous-line'
    const previousIndex = previousTextIndex(uiState.syncIndex)
    previous.textContent = previousIndex >= 0 ? uiState.syncLines[previousIndex].text : ''
    if (previousIndex >= 0) previous.dataset.lineKey = String(keyOf(uiState.syncLines[previousIndex]))

    const mainLine = document.createElement('div')
    mainLine.id = 'hokensync-main-line'
    const currentLine = uiState.syncLines[uiState.syncIndex]
    mainLine.textContent = currentLine?.isBreak ? t('••• Проигрыш •••') : currentLine?.text ?? t('Синхронизация закончена')
    if (currentLine?.isBreak) mainLine.style.opacity = '0.5'
    if (currentLine) mainLine.dataset.lineKey = String(keyOf(currentLine))

    const nextLines = document.createElement('div')
    nextLines.id = 'hokensync-next-lines'

    nextTextIndexes(uiState.syncIndex, 3).forEach((index) => {
        const element = document.createElement('div')
        element.className = 'hokensync-next-line'
        element.textContent = uiState.syncLines[index].text
        element.dataset.lineKey = String(keyOf(uiState.syncLines[index]))
        nextLines.appendChild(element)
    })

    const hint = document.createElement('div')
    hint.id = 'hokensync-sync-hint'
    const syncStep = getHokenSettings().seekStepSync

    hint.textContent = t(
        'Enter – метка | B – проигрыш | Backspace – вернуть строку | ← / → {n} с (зажми — быстрее) | Space – пауза | ESC – закрыть',
        { n: syncStep },
    )

    const controls = document.createElement('div')
    controls.id = 'hokensync-buttons'

    const playPauseButton = createButton(
        isPlaying() ? '⏸ Пауза' : '▶ Играть',
        () => {
            togglePlayPause()
            updateSyncPlayButton(playPauseButton)
        },
    )

    playPauseButton.style.width = '100px'
    playPauseButton.style.minWidth = '100px'

    controls.appendChild(createButton('⏮ С начала', () => {
        if (isPlaying()) pause()
        setProgress(0)
        updateSyncPlayButton(playPauseButton)
    }))

    controls.appendChild(playPauseButton)
    controls.appendChild(createButton(t('−{n} с', { n: syncStep }), () => skipBackward(syncStep)))
    controls.appendChild(createButton(t('+{n} с', { n: syncStep }), () => skipForward(syncStep)))

    const retakeButton = createButton('← Последняя строка', retakeCurrentSyncLine)
    retakeButton.disabled = uiState.syncIndex <= 0
    controls.appendChild(retakeButton)
    controls.appendChild(createButton('♫ Проигрыш', markBreakDuringSync))
    controls.appendChild(createButton('Назад', cancelSyncToText, 'ml-auto'))

    uiState.content.appendChild(top)
    uiState.content.appendChild(previous)
    uiState.content.appendChild(mainLine)
    uiState.content.appendChild(nextLines)

    const seekRow = createSeekBar()

    if (seekRow) uiState.content.appendChild(seekRow)

    uiState.content.appendChild(hint)
    uiState.content.appendChild(controls)

    playSyncShift(before, direction)

    updateSyncAnimation(currentTime, progress, playPauseButton)
}

const CLOCK_ROLL_MS = 260
const CLOCK_ROLL_EASING = 'cubic-bezier(.22, 1, .36, 1)'

// Время как счётчик: минуты и секунды «перелистываются» сверху вниз при смене цифры,
// а сотые доли непрерывно прокручиваются в такт позиции (положение ленты цифр зависит от дробной части).
function createRollingClock(container: HTMLElement): (position: number) => void {
    let cells: HTMLSpanElement[] = []
    let strips: HTMLSpanElement[] = []
    let shown = ''

    const roll = (cell: HTMLSpanElement, next: string): void => {
        const current = cell.firstElementChild as HTMLElement | null

        if (!current) {
            cell.textContent = next
            return
        }

        cell.querySelectorAll('.hokensync-clock-old').forEach((element) => element.remove())
        current.getAnimations().forEach((animation) => animation.cancel())

        const old = current.cloneNode(true) as HTMLElement

        old.className = 'hokensync-clock-old'
        cell.appendChild(old)
        current.textContent = next

        current.animate(
            [
                { transform: 'translateY(-100%)', opacity: 0 },
                { transform: 'none', opacity: 1 },
            ],
            { duration: CLOCK_ROLL_MS, easing: CLOCK_ROLL_EASING },
        )

        old.animate(
            [
                { transform: 'none', opacity: 1 },
                { transform: 'translateY(100%)', opacity: 0 },
            ],
            { duration: CLOCK_ROLL_MS, easing: CLOCK_ROLL_EASING, fill: 'forwards' },
        ).onfinish = () => old.remove()
    }

    // Лента из двух цифр: сверху следующая, снизу текущая. fraction 0 — видна текущая, к 1 она уезжает вниз, а сверху въезжает следующая.
    const setStrip = (strip: HTMLSpanElement, current: number, fraction: number, smooth: boolean): void => {
        const top = strip.firstElementChild as HTMLElement
        const bottom = strip.lastElementChild as HTMLElement

        top.textContent = String((current + 1) % 10)
        bottom.textContent = String(current)
        strip.style.transform = `translateY(${smooth ? -(1 - fraction) * 50 : -50}%)`
    }

    return (position: number): void => {
        const safe = Math.max(0, position)
        const total = Math.floor(safe * 100)
        const minutes = Math.floor(total / 6000)
        const seconds = Math.floor(total / 100) % 60
        const hundredths = total % 100
        const text = `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}.${String(hundredths).padStart(2, '0')}`

        // Первый показ или изменилась длина (99:59 → 100:00): собираем ячейки заново.
        if (text.length !== shown.length) {
            container.replaceChildren()
            cells = []
            strips = []

            for (let index = 0; index < text.length; index += 1) {
                const cell = document.createElement('span')

                cell.className = 'hokensync-clock-cell'

                if (index >= text.length - 2) {
                    const strip = document.createElement('span')

                    strip.className = 'hokensync-clock-strip'
                    strip.appendChild(document.createElement('span'))
                    strip.appendChild(document.createElement('span'))
                    cell.appendChild(strip)
                    strips.push(strip)
                } else {
                    const digit = document.createElement('span')

                    digit.className = 'hokensync-clock-digit'
                    digit.textContent = text[index]
                    cell.appendChild(digit)
                }

                container.appendChild(cell)
                cells.push(cell)
            }

            shown = text.slice(0, text.length - 2) + '--'
        }

        const smooth = !getHokenSettings().animationsOff && !window.matchMedia('(prefers-reduced-motion: reduce)').matches
        const rollUntil = text.length - 2

        // Минуты и секунды: при смене цифры перелистываем (без анимации, если она отключена).
        for (let index = 0; index < rollUntil; index += 1) {
            if (text[index] === shown[index]) continue

            if (smooth && shown[index] !== undefined && /\d/.test(shown[index])) roll(cells[index], text[index])
            else (cells[index].firstElementChild as HTMLElement).textContent = text[index]
        }

        // Сотые доли: непрерывная прокрутка. Десятые доли идут за 100 мс на цифру, сотые за 10 мс.
        const tenths = safe * 10 - Math.floor(safe * 10)
        const hundredthsFraction = safe * 100 - Math.floor(safe * 100)

        setStrip(strips[0], Math.floor(hundredths / 10), tenths, smooth)
        setStrip(strips[1], hundredths % 10, hundredthsFraction, smooth)

        shown = text
    }
}

// Плеер отдаёт позицию редкими шагами: между обновлениями достраиваем время по часам, чтобы сотые доли шли ровно.
function createPositionSmoother(): (sample: number | null, playing: boolean, seeking: boolean) => number {
    let shown: number | null = null
    let lastSample: number | null = null
    let base = 0
    let baseAt = 0

    return (sample, playing, seeking) => {
        const now = performance.now()

        if (sample === null) return shown ?? 0

        // Пауза, перемотка или первый кадр: показываем позицию как есть.
        if (seeking || !playing || shown === null) {
            shown = sample
            base = sample
            baseAt = now
            lastSample = sample

            return shown
        }

        // Плеер вернул позицию назад: это перемотка или смена места (например, старт с начала), а не обычный ход.
        const rewound = lastSample !== null && sample < lastSample - 0.05

        if (sample !== lastSample) {
            lastSample = sample
            base = sample
            baseAt = now
        }

        // Большой разрыв с плеером (перемотка в любую сторону или чужая позиция при старте): показываем позицию плеера.
        if (rewound || Math.abs(shown - sample) > 1) {
            shown = sample
            base = sample
            baseAt = now

            return shown
        }

        const predicted = base + (now - baseAt) / 1000

        // В обычном ходе назад по времени не идём: новое значение плеера может чуть отставать.
        shown = Math.max(shown, predicted)

        return shown
    }
}

let seekBar: HTMLInputElement | null = null
let seekDragging = false

// Полоса перемотки: тянешь в любое место песни; чёрточки показывают, где уже стоят таймкоды (жёлтые — проигрыши).
function createSeekBar(): HTMLDivElement | null {
    const duration = uiState.currentTrack?.duration

    seekBar = null
    seekDragging = false

    if (typeof duration !== 'number' || duration <= 0) return null

    const wrap = document.createElement('div')
    const track = document.createElement('div')
    const input = document.createElement('input')
    const marks = document.createElement('div')
    const total = document.createElement('span')
    let lastSent = 0

    wrap.id = 'hokensync-seekbar'
    track.className = 'hokensync-seek-track'
    marks.className = 'hokensync-seek-marks'
    total.className = 'hokensync-seek-total'
    total.textContent = formatTime(duration).slice(0, 5)

    input.type = 'range'
    input.min = '0'
    input.max = String(duration)
    input.step = '0.1'
    input.value = String(getProgressSeconds() ?? 0)
    input.style.setProperty('--seek-progress', `${(Number(input.value) / duration) * 100}%`)
    input.setAttribute('aria-label', t('Перемотка песни'))

    uiState.syncLines.forEach((line) => {
        if (line.time === null) return

        const mark = document.createElement('span')

        mark.className = line.isBreak ? 'hokensync-seek-mark break' : 'hokensync-seek-mark'
        mark.style.left = `${Math.min(100, (line.time / duration) * 100)}%`
        marks.appendChild(mark)
    })

    const finish = (): void => {
        seekDragging = false
        input.blur()
    }

    input.addEventListener('pointerdown', () => {
        seekDragging = true
        window.addEventListener('pointerup', finish, { once: true })
    })

    // Во время перетаскивания позиция уходит в плеер не чаще раза в 80 мс, а в конце отправляется точное значение.
    input.addEventListener('input', () => {
        const value = Number(input.value)
        const now = performance.now()

        input.style.setProperty('--seek-progress', `${(value / duration) * 100}%`)

        if (now - lastSent >= 80) {
            lastSent = now
            setProgress(value)
        }
    })

    input.addEventListener('change', () => setProgress(Number(input.value)))

    track.appendChild(input)
    track.appendChild(marks)
    wrap.appendChild(track)
    wrap.appendChild(total)
    seekBar = input

    return wrap
}

function syncSeekBar(position: number | null): void {
    if (!seekBar || seekDragging || position === null) return

    seekBar.value = String(position)
    seekBar.style.setProperty('--seek-progress', `${(position / Number(seekBar.max)) * 100}%`)
}

function clearSyncAnimation(): void {
    if (uiState.syncAnimationFrame) {
        window.cancelAnimationFrame(uiState.syncAnimationFrame)
        uiState.syncAnimationFrame = 0
    }
}

function updateSyncPlayButton(button: HTMLButtonElement): void {
    button.textContent = t(isPlaying() ? '⏸ Пауза' : '▶ Играть')
}

function updateSyncAnimation(
    timeElement: HTMLDivElement,
    progressElement: HTMLDivElement,
    playPauseButton: HTMLButtonElement,
): void {
    clearSyncAnimation()

    const setClock = createRollingClock(timeElement)
    const smoothPosition = createPositionSmoother()
    let lastPosition: number | null = null

    const update = () => {
        if (uiState.currentMode !== 'sync') {
            uiState.syncAnimationFrame = 0
            return
        }

        const playing = isPlaying()

        // Во время перемотки клавишами показываем позицию перемотки, а не отстающую позицию плеера.
        const position = getSeekPosition() ?? getProgressSeconds()

        // Трек дошёл до конца и из-за повтора начался заново: ставим на паузу, метки не должны уехать.
        if (trackJustRestarted(lastPosition, position, uiState.currentTrack?.duration) && isPlaying()) {
            pause()
            showToast('Трек дошёл до конца', 'info', 'Музыка на паузе. Перемотай назад и продолжай.')
        }

        lastPosition = position

        const shownPosition = smoothPosition(position, playing, getSeekPosition() !== null)

        syncSeekBar(position === null ? null : shownPosition)
        setClock(shownPosition)
        progressElement.textContent = progressLabel()
        updateSyncPlayButton(playPauseButton)

        uiState.syncAnimationFrame = window.requestAnimationFrame(update)
    }

    uiState.syncAnimationFrame = window.requestAnimationFrame(update)
}

// «Назад» при разметке: возвращаем в редактор текста, окно не закрываем.
// Музыку ставим на паузу, как на других экранах «Назад». Если таймкоды уже ставили, разметка остаётся в черновике.
function cancelSyncToText(): void {
    if (uiState.currentMode !== 'sync') return

    clearSyncAnimation()
    if (isPlaying()) pause()

    uiState.navigation.showTextEditor()
}

export function retakeCurrentSyncLine(): void {
    if (uiState.currentMode !== 'sync' || !uiState.currentTrack) return

    const result = retakeLastLine(uiState.syncLines, uiState.syncIndex)
    if (!result) return

    uiState.syncIndex = result.index

    // Музыку не останавливаем: она продолжает играть, но с таймкода предыдущей строки (он остаётся на месте),
    // чтобы услышать её конец и заново поставить метку на этой. Если строка первая, песня идёт с начала.
    const previous = getPreviousTextLineIndex(uiState.syncLines, result.index)

    setProgress(previous >= 0 ? uiState.syncLines[previous].time ?? 0 : 0)

    saveCurrentDraft()
    renderSyncScreen()
}

// Если после возврата к разметке последняя строка оказалась позже своего конца, прежний конец убираем:
// на проверке он будет задан заново.
function dropInvalidEndMarker(): void {
    const lines = uiState.syncLines
    const last = getLastTextLineIndex(lines)
    const end = getEndMarkerIndex(lines)

    if (last < 0 || end < 0) return

    const lastTime = lines[last].time
    const endTime = lines[end].time

    if (lastTime !== null && endTime !== null && endTime <= lastTime + 0.05) {
        lines.splice(end, 1)
    }
}

function finishMarking(): void {
    clearSyncAnimation()
    pause()
    dropInvalidEndMarker()

    let earliestChangedIndex = uiState.syncLines.length

    for (let i = 0; i < uiState.syncLines.length; i++) {
        const line = uiState.syncLines[i]
        if (line.isBreak) continue

        const oldTime = uiState.reviewReturnTimes.get(line)

        if (
            uiState.reviewReturnTimes.has(line) &&
            oldTime !== line.time
        ) {
            earliestChangedIndex = i
            break
        }
    }

    uiState.reviewIndex = Math.min(
        uiState.reviewReturnIndex,
        earliestChangedIndex,
    )

    uiState.navigation.showReviewScreen(false, true)
}

// Проигрыш при разметке: метка ставится на текущем моменте между уже размеченной строкой и текущей.
export function markBreakDuringSync(): void {
    if (uiState.currentMode !== 'sync' || !uiState.currentTrack) return

    const index = uiState.syncIndex
    const time = getProgressSeconds()

    if (time === null) return

    const previous = uiState.syncLines[index - 1]

    if (!previous) {
        showToast('Проигрыш пока нельзя поставить', 'warning', 'Сначала поставь метку на первой строке.')
        return
    }

    const wasBreak = previous.isBreak === true
    const textLine = uiState.syncLines[wasBreak ? index - 2 : index - 1]

    if (!textLine || textLine.time === null || time <= textLine.time + 0.2) {
        showToast('Проигрыш слишком рано', 'warning', 'Он должен начаться позже начала предыдущей строки.')
        return
    }

    if (wasBreak) {
        previous.time = time
    } else {
        uiState.syncLines.splice(index, 0, { text: '', time, isBreak: true })
        uiState.syncIndex += 1
    }

    saveCurrentDraft()

    showToast(
        wasBreak ? 'Проигрыш изменён' : 'Проигрыш поставлен',
        wasBreak ? 'info' : 'success',
        t('После «{line}» · {time}', { line: textLine.text, time: formatTime(time) }),
    )

    renderSyncScreen()
}

export function markCurrentLine(): void {
    if (
        uiState.currentMode !== 'sync' ||
        uiState.syncIndex >= uiState.syncLines.length ||
        !uiState.currentTrack
    ) {
        return
    }

    const time = getProgressSeconds()
    if (time === null) return

    uiState.syncLines[uiState.syncIndex].time = time
    uiState.syncIndex += 1

    // Проигрыши и конец последней строки при разметке пропускаем: их время не перезаписываем.
    while (
        uiState.syncIndex < uiState.syncLines.length &&
        uiState.syncLines[uiState.syncIndex].isBreak
    ) {
        uiState.syncIndex += 1
    }

    saveCurrentDraft()

    if (uiState.syncIndex >= uiState.syncLines.length) {
        finishMarking()
        return
    }

    renderSyncScreen()
}

export function returnToSyncEditing(): void {
    if (uiState.currentMode !== 'review' || !uiState.syncLines.length) return

    clearPreviewTimers()
    if (isPlaying()) pause()

    uiState.reviewReturnIndex = uiState.reviewIndex
    uiState.reviewReturnTimes = new WeakMap()

    uiState.syncLines.forEach((line) => {
        uiState.reviewReturnTimes.set(line, line.time)
    })

    let lastTextIndex = -1

    for (let i = uiState.syncLines.length - 1; i >= 0; i -= 1) {
        const line = uiState.syncLines[i]

        if (!line.isBreak && line.time !== null) {
            lastTextIndex = i
            break
        }
    }

    if (lastTextIndex < 0) return

    uiState.syncIndex = lastTextIndex
    uiState.currentMode = 'sync'
    renderSyncScreen()

    const lastTime = uiState.syncLines[lastTextIndex].time

    if (lastTime !== null) {
        setProgress(Math.max(0, lastTime - 0.5))
    }

    play()
}
