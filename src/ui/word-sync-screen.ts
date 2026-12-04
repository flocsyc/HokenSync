// Экран «Разметка слов» своего текста. Каждая строка открывается с черновыми таймкодами слов (перенесёнными с такой же размеченной
// строки, а если такой нет, разложенными по слогам), которые правят на слух:
//  • выбрал слово (клик, Tab) — песня играет ровно с его таймкода, по звуку слышно, попал таймкод или нет;
//  • стрелки ← / → сдвигают таймкод, после каждого сдвига песня снова играет с него; границы можно тянуть мышью на шкале;
//  • пробел ставит таймкод выбранному слову на текущий момент (если проще услышать и нажать, чем двигать).
// Принятая строка (Enter) сразу сохраняется в тексте, поэтому выход из экрана ничего не теряет. Логика — в word-marks.ts.
import { getProgressSeconds, isPlaying, pause, play, setProgress, togglePlayPause } from '../pulsesync'
import { formatTime } from '../lyrics'
import { getHokenSettings } from '../hoken-settings'
import { getSavedLyrics, saveLyrics, type SavedLyrics } from '../storage'
import {
    buildMarkLines,
    clearMarks,
    confirmLine,
    copyFromRepeat,
    countMarked,
    isMarked,
    layoutWords,
    lineEnd,
    markWord,
    nudgeMark,
    restoreSnapshot,
    snapshotOf,
    toWordLines,
    type MarkLine,
    type MarkSnapshot,
} from '../word-marks'
import { createButton, setContent } from './common'
import { uiState, clearPreviewTimers } from './state'
import { showToast } from './toast'
import { t } from '../i18n'

// Перед началом строки возвращаемся назад на столько секунд, чтобы успеть приготовиться, а после конца играем ещё немного.
const LEAD_IN_SECONDS = 1.0
const TAIL_SECONDS = 0.6
// Шкала показывает не больше стольких секунд строки: после длинной паузы слова иначе стали бы крошечными.
const MAX_SPAN_SECONDS = 12
// Ширина слова на шкале, пока его конец неизвестен (слово отмечено последним и строка не закончена).
const OPEN_WORD_SECONDS = 0.35
const SAVE_DELAY_MS = 500
// Конец последнего слова проверяют по звуку перед ним: играем с этим отступом до отметки конца.
const END_LEAD_IN_SECONDS = 0.7
const STEP = 0.05
const STEP_FINE = 0.01

let marks: MarkLine[] = []
// Прошлые состояния отметок каждой строки: «Отменить» откатывает последнюю правку.
const history = new WeakMap<MarkLine, MarkSnapshot[]>()
const HISTORY_LIMIT = 40
let current = 0
let base: SavedLyrics | null = null
// Выбранное слово: его начало отметит пробел. Число слов в строке означает «конец последнего слова».
let selected = 0
let loop = true
let clockFrame = 0
let saveTimer = 0

// Запоминает состояние строки перед правкой.
function remember(line: MarkLine): void {
    const past = history.get(line) ?? []

    past.push(snapshotOf(line))
    if (past.length > HISTORY_LIMIT) past.shift()
    history.set(line, past)
}

function stopClock(): void {
    if (clockFrame) window.cancelAnimationFrame(clockFrame)

    clockFrame = 0
}

// Записывает в свой текст разметку всех подтверждённых строк. false — запись не удалась.
function persistNow(): boolean {
    window.clearTimeout(saveTimer)
    saveTimer = 0

    if (!base || !uiState.currentTrack) return false

    const latest = getSavedLyrics(uiState.currentTrack.title, uiState.currentTrack.artist) ?? base

    base = { ...latest, words: toWordLines(marks), savedAt: Date.now() }

    return saveLyrics(base)
}

// Правки идут пачками: пишем в хранилище не на каждую, а через полсекунды после последней.
function persistSoon(): void {
    window.clearTimeout(saveTimer)
    saveTimer = window.setTimeout(() => void persistNow(), SAVE_DELAY_MS)
}

// Окно шкалы: подогнано под слова строки, а не под всё время до следующей строки (иначе после паузы слова занимали бы лишь край
// шкалы). Вычисляется при открытии строки и дальше не сжимается, чтобы при правках слова не прыгали; растёт, если отметку увели вправо.
let view: { line: MarkLine; from: number; to: number } | null = null

const VIEW_BEFORE_SECONDS = 0.3
const VIEW_AFTER_SECONDS = 0.8
const VIEW_MIN_SECONDS = 2

function viewOf(line: MarkLine): { from: number; to: number } {
    const known = line.marks.length ? lineEnd(line) : Math.min(line.end, line.start + 4)

    if (!view || view.line !== line) {
        view = { line, from: Math.max(0, line.start - VIEW_BEFORE_SECONDS), to: Math.max(known, line.start + VIEW_MIN_SECONDS) + VIEW_AFTER_SECONDS }
    } else if (known + 0.3 > view.to) {
        view.to = known + VIEW_AFTER_SECONDS
    }

    return view
}

// Окно повтора: от чуть раньше начала строки до чуть позже её конца.
function windowOf(line: MarkLine): { from: number; to: number } {
    const known = line.marks.length ? lineEnd(line) : 0

    return { from: Math.max(0, line.start - LEAD_IN_SECONDS), to: Math.max(Math.min(line.end, line.start + MAX_SPAN_SECONDS), known) + TAIL_SECONDS }
}

function replay(from?: number): void {
    const line = marks[current]

    if (!line) return

    setProgress(from ?? windowOf(line).from)
    if (!isPlaying()) play()
}

function goTo(index: number, playFromLine = true): void {
    if (!marks.length) return

    // Непроверенное время (перенесённое с повтора) уходящей строки не сохраняем.
    const leaving = marks[current]

    if (leaving?.provisional) clearMarks(leaving)

    persistNow()

    current = Math.min(Math.max(0, index), marks.length - 1)

    const line = marks[current]

    // Пустая строка: черновые таймкоды с такой же размеченной строки, а если такой нет, по слогам.
    if (!line.marks.length && !copyFromRepeat(line, marks)) layoutWords(line)
    view = null

    // Размечена не до конца: продолжаем с первого неотмеченного слова; иначе сначала.
    selected = line.provisional || line.marks.length >= line.words.length ? 0 : line.marks.length
    render()

    if (playFromLine) replay()
}

export function startWordSync(saved: SavedLyrics): void {
    const track = uiState.currentTrack

    if (!track) return

    const lines = buildMarkLines(saved.lrc, saved.words, track.duration)

    if (!lines.length) {
        showToast('Нет строк', 'error', t('В тексте нет строк с таймкодами. Сначала расставь таймкоды.'))

        return
    }

    clearPreviewTimers()
    marks = lines
    base = saved
    current = 0
    selected = 0
    uiState.playbackControlActive = true

    // Начинаем с первой строки, у которой слова ещё не размечены.
    const firstOpen = marks.findIndex((line) => !isMarked(line))

    goTo(firstOpen >= 0 ? firstOpen : 0)
}

// --- Отметки ---

// Пробел: отмечает начало выбранного слова (с поправкой на реакцию) и выбирает следующее.
export function stampCurrentWord(): void {
    const line = marks[current]
    const position = getProgressSeconds()

    if (!line || position === null) return

    // Слово можно отметить, только если все слова перед ним отмечены: выбранное, но дальше первого неотмеченного — сводим к нему.
    const target = Math.min(selected, line.marks.length)

    remember(line)

    if (!markWord(line, target, position - getHokenSettings().wordTapDelay / 1000)) {
        history.get(line)?.pop()

        return
    }

    selected = Math.min(target + 1, line.words.length)

    if (isMarked(line)) persistSoon()

    render()
}

// «Отменить» откатывает последнюю правку строки (отметку, сдвиг, перетаскивание).
export function undoWordStamp(): void {
    const line = marks[current]
    const snapshot = line ? history.get(line)?.pop() : undefined

    if (!line || !snapshot) return

    restoreSnapshot(line, snapshot)
    selected = Math.min(selected, line.words.length)
    persistSoon()
    render()
}

export function selectWord(index: number, listen = false): void {
    const line = marks[current]

    if (!line) return

    selected = Math.min(Math.max(0, index), line.words.length)
    render()

    // Выбрали отмеченное слово: песня играет ровно с его таймкода, по звуку слышно, попал он или нет. Конец последнего слова
    // проверяют по звуку перед ним, поэтому играем чуть раньше.
    if (!listen) return

    if (selected < line.marks.length) replay(line.marks[selected])
    else if (selected === line.words.length && line.marks.length === line.words.length) replay(Math.max(0, lineEnd(line) - END_LEAD_IN_SECONDS))
}

export function selectNextWord(step: number): void {
    const line = marks[current]

    if (!line) return

    const count = line.words.length + 1

    selectWord((selected + step + count) % count)
}

// Песня играет ровно с таймкода выбранного слова (для конца последнего слова — чуть раньше конца).
function replayAtSelected(line: MarkLine): void {
    if (selected < line.words.length) replay(line.marks[selected])
    else replay(Math.max(0, lineEnd(line) - END_LEAD_IN_SECONDS))
}

// Сдвиг выбранной границы и проигрывание с неё: результат слышно сразу.
export function nudgeSelected(delta: number): void {
    const line = marks[current]

    if (!line) return

    remember(line)

    if (!nudgeMark(line, selected, delta)) {
        history.get(line)?.pop()

        return
    }

    persistSoon()
    render()
    replayAtSelected(line)
}

export function acceptLine(): void {
    const line = marks[current]

    if (!line) return

    if (line.marks.length === line.words.length) confirmLine(line)

    if (current + 1 >= marks.length) {
        finish()

        return
    }

    goTo(current + 1)
}

// «Сбросить строку»: все таймкоды слов заново черновые (с такой же размеченной строки или по слогам).
export function resetLine(): void {
    const line = marks[current]

    if (!line) return

    remember(line)
    clearMarks(line)
    if (!copyFromRepeat(line, marks)) layoutWords(line)
    view = null
    persistNow()
    selected = 0
    render()
    replay()
}

export function toggleLoop(): void {
    loop = !loop
    render()
}

export function previousWordLine(): void {
    goTo(current - 1)
}

export function nextWordLine(): void {
    goTo(current + 1)
}

export function pausePlayWordSync(): void {
    togglePlayPause()
}

export function replayWordLine(): void {
    replay()
}

// Клавиши экрана. true — клавиша обработана (keyboard.ts не даёт ей идти дальше).
export function handleWordSyncKey(event: KeyboardEvent): boolean {
    switch (event.code) {
        case 'Space':
            stampCurrentWord()

            return true
        case 'Enter':
        case 'NumpadEnter':
            acceptLine()

            return true
        case 'Backspace':
            undoWordStamp()

            return true
        case 'Tab':
            selectNextWord(event.shiftKey ? -1 : 1)

            return true
        case 'ArrowLeft':
        case 'ArrowRight':
            nudgeSelected((event.code === 'ArrowLeft' ? -1 : 1) * (event.shiftKey ? STEP_FINE : STEP))

            return true
        case 'ArrowUp':
            previousWordLine()

            return true
        case 'ArrowDown':
            nextWordLine()

            return true
        case 'KeyR':
            resetLine()

            return true
        case 'KeyP':
            pausePlayWordSync()

            return true
        case 'KeyL':
            toggleLoop()

            return true
        case 'KeyA':
            replayWordLine()

            return true
        default:
            return false
    }
}

function finish(): void {
    stopClock()

    const line = marks[current]

    if (line?.provisional) clearMarks(line)

    if (!persistNow()) showToast('Не сохранилось', 'error', t('Не удалось записать разметку слов. Проверь место в хранилище.'))
    else showToast('Разметка сохранена', 'success', t('Размечено строк: {n}', { n: countMarked(marks) }))

    if (isPlaying()) pause()

    uiState.playbackControlActive = false
    uiState.navigation.showTextEditor()
}

function render(): void {
    const content = uiState.content
    const line = marks[current]

    if (!content || !line) return

    uiState.currentMode = 'word-sync'
    stopClock()
    setContent()

    const { from, to } = viewOf(line)
    const span = Math.max(to - from, 0.5)
    const percent = (time: number): number => Math.min(Math.max(((time - from) / span) * 100, 0), 100)
    const timeAt = (clientX: number, rect: DOMRect): number => from + Math.min(Math.max((clientX - rect.left) / rect.width, 0), 1) * span

    const top = document.createElement('div')
    const clock = document.createElement('div')
    const progress = document.createElement('div')

    top.id = 'hokensync-sync-top'
    clock.id = 'hokensync-current-time'
    clock.textContent = formatTime(getProgressSeconds() ?? 0)
    progress.id = 'hokensync-progress'
    progress.textContent = t('Строка {a} из {b}, размечено {n}', { a: current + 1, b: marks.length, n: countMarked(marks) })
    top.append(clock, progress)

    // Слова строки: отмеченные залиты, выбранное обведено, звучащее светится.
    const main = document.createElement('div')
    const wordEls: HTMLElement[] = []

    main.id = 'hokensync-main-line'
    main.className = 'hs-ws-line'

    line.words.forEach((word, index) => {
        const element = document.createElement('span')

        element.className = 'hs-ws-word'
        element.textContent = word
        element.classList.toggle('is-done', index < line.marks.length)
        element.classList.toggle('is-selected', index === selected)
        element.addEventListener('click', () => selectWord(index, true))
        wordEls.push(element)
        main.appendChild(element)
    })

    // Конец последнего слова: тоже можно выбрать и отметить.
    const endChip = document.createElement('span')

    endChip.className = 'hs-ws-end'
    endChip.textContent = '⏹'
    endChip.title = t('Конец последнего слова')
    endChip.classList.toggle('is-selected', selected === line.words.length)
    endChip.addEventListener('click', () => selectWord(line.words.length, true))
    main.appendChild(endChip)

    // Шкала времени строки: отрезки слов, границы-ручки, бегущий курсор.
    const timeline = document.createElement('div')
    const playhead = document.createElement('div')
    const segs: HTMLElement[] = []
    const grips: HTMLElement[] = []
    const endGrip = document.createElement('div')

    timeline.className = 'hs-ws-tl'
    playhead.className = 'hs-ws-playhead'

    // Подпись шкалы: что это и как с ней работать.
    const caption = document.createElement('div')

    caption.className = 'hs-ws-tlcap'
    caption.textContent = t('Шкала строки: клик или перетаскивание по линейке внизу — перемотка, границы слов можно тянуть')

    // Линейка времени внизу шкалы: засечки и подписи секунд. По ней перематывают песню (клик и перетаскивание).
    const ruler = document.createElement('div')

    ruler.className = 'hs-ws-ruler'

    const tickEvery = span > 8 ? 1 : 0.5
    const labelEvery = span > 8 ? 2 : 1

    for (let tick = Math.ceil(from / tickEvery) * tickEvery; tick <= to; tick += tickEvery) {
        const mark = document.createElement('span')
        const whole = Math.abs(tick / labelEvery - Math.round(tick / labelEvery)) < 1e-6

        mark.className = whole ? 'hs-ws-tick is-label' : 'hs-ws-tick'
        mark.style.left = `${percent(tick)}%`

        if (whole) {
            const minutes = Math.floor(tick / 60)

            mark.dataset.label = `${minutes}:${String(Math.round(tick - minutes * 60)).padStart(2, '0')}`
        }

        ruler.appendChild(mark)
    }

    let scrubbing = false
    let lastScrub = 0

    ruler.addEventListener('pointerdown', (event) => {
        event.preventDefault()
        ruler.setPointerCapture(event.pointerId)
        scrubbing = true
        setProgress(timeAt(event.clientX, timeline.getBoundingClientRect()))
    })
    ruler.addEventListener('pointermove', (event) => {
        // Перемотка во время перетаскивания, не чаще раза в 80 мс: плеер не успевает за каждым движением мыши.
        if (!scrubbing || Date.now() - lastScrub < 80) return

        lastScrub = Date.now()
        setProgress(timeAt(event.clientX, timeline.getBoundingClientRect()))
    })
    ruler.addEventListener('pointerup', (event) => {
        if (!scrubbing) return

        scrubbing = false
        ruler.releasePointerCapture(event.pointerId)
        setProgress(timeAt(event.clientX, timeline.getBoundingClientRect()))
    })

    // Положение отрезков и ручек по текущим отметкам: вызывается при перетаскивании без перерисовки экрана.
    const layout = (): void => {
        line.words.forEach((_word, index) => {
            const seg = segs[index]
            const grip = grips[index]
            const marked = index < line.marks.length

            seg.hidden = !marked
            grip.hidden = !marked

            if (!marked) return

            const start = line.marks[index]
            const end = index + 1 < line.marks.length ? line.marks[index + 1] : line.marks.length === line.words.length ? lineEnd(line) : start + OPEN_WORD_SECONDS

            seg.style.left = `${percent(start)}%`
            seg.style.width = `${Math.max(percent(end) - percent(start), 0.4)}%`
            grip.style.left = `${percent(start)}%`
        })

        const complete = line.marks.length === line.words.length

        endGrip.hidden = !complete

        if (complete) endGrip.style.left = `${percent(lineEnd(line))}%`
    }

    // Перетаскивание ручки: время считается по положению мыши на шкале.
    const bindGrip = (grip: HTMLElement, index: number): void => {
        let dragging = false

        grip.addEventListener('pointerdown', (event) => {
            event.preventDefault()
            event.stopPropagation()
            grip.setPointerCapture(event.pointerId)
            dragging = true
            selected = index
            remember(line)
        })
        grip.addEventListener('pointermove', (event) => {
            if (!dragging) return

            markWord(line, index, timeAt(event.clientX, timeline.getBoundingClientRect()))
            layout()
        })
        grip.addEventListener('pointerup', (event) => {
            if (!dragging) return

            dragging = false
            grip.releasePointerCapture(event.pointerId)
            persistSoon()
            render()

            replayAtSelected(line)
        })
    }

    line.words.forEach((word, index) => {
        const seg = document.createElement('div')
        const grip = document.createElement('div')

        seg.className = 'hs-ws-seg'
        seg.classList.toggle('is-selected', index === selected)
        seg.classList.toggle('is-open', index === line.marks.length - 1 && line.marks.length < line.words.length)
        seg.textContent = word
        seg.addEventListener('click', () => selectWord(index, true))
        grip.className = 'hs-ws-grip'
        grip.title = t('Потяни, чтобы сдвинуть начало слова')
        bindGrip(grip, index)
        segs.push(seg)
        grips.push(grip)
        timeline.append(seg, grip)
    })

    endGrip.className = 'hs-ws-grip is-end'
    endGrip.title = t('Потяни, чтобы сдвинуть конец слова')
    bindGrip(endGrip, line.words.length)
    timeline.append(endGrip, ruler, playhead)
    layout()

    // Клик по пустому месту шкалы перематывает песню туда.
    timeline.addEventListener('click', (event) => {
        if (event.target === timeline) setProgress(timeAt(event.clientX, timeline.getBoundingClientRect()))
    })

    // Что выбрано и в каком состоянии строка.
    const info = document.createElement('div')

    info.id = 'hokensync-sync-hint'
    info.className = 'hs-ws-info'

    if (selected < line.words.length) {
        info.textContent =
            selected < line.marks.length
                ? `${line.words[selected]} — ${formatTime(line.marks[selected])}`
                : selected === line.marks.length
                  ? t('Следующее слово: {word}. Пробел — когда оно начинает звучать', { word: line.words[selected] })
                  : t('Сначала отметь слова перед этим')
    } else {
        info.textContent = line.marks.length === line.words.length ? `${t('Конец')} — ${formatTime(lineEnd(line))}` : t('Сначала отметь все слова')
    }

    if (line.provisional) info.textContent += ` · ${t('таймкоды черновые: проверь на слух и нажми Enter')}`

    const rows = document.createElement('div')

    rows.className = 'hs-ws-rows'

    marks.forEach((item, index) => {
        const row = document.createElement('button')

        row.type = 'button'
        row.className = 'hs-ws-row'
        row.classList.toggle('is-current', index === current)
        row.classList.toggle('is-marked', isMarked(item))
        row.textContent = item.text
        row.addEventListener('click', () => goTo(index))
        rows.appendChild(row)
    })

    const hint = document.createElement('div')

    hint.className = 'hs-ws-hint'
    hint.textContent = t('Клик / Tab — выбрать слово: песня играет с его таймкода | ← / → — сдвинуть таймкод | Пробел — поставить его на текущий момент | Backspace — отменить | Enter — принять строку')

    const controls = document.createElement('div')

    controls.id = 'hokensync-buttons'

    // Кнопок немного; остальное на клавишах и на самом экране: строку выбирают в списке, границы слов тянут на шкале.
    const playButton = createButton(isPlaying() ? '⏸' : '▶', () => {
        togglePlayPause()
        playButton.textContent = isPlaying() ? '▶' : '⏸'
    })

    controls.append(
        createButton(t('Поставить таймкод'), stampCurrentWord, 'primary'),
        createButton(t('Отменить'), undoWordStamp),
        createButton(t('Сбросить строку'), resetLine),
        playButton,
        createButton(t('Принять и дальше'), acceptLine, 'primary ml-auto'),
        createButton(t('Готово'), finish),
    )

    content.append(top, main, caption, timeline, info, rows, hint, controls)

    // Каждый кадр: время, курсор на шкале, звучащее слово, кнопка паузы и повтор строки по кругу.
    const tick = (): void => {
        if (uiState.currentMode !== 'word-sync' || !clock.isConnected) return

        const position = getProgressSeconds()

        clock.textContent = formatTime(position ?? 0)
        playButton.textContent = isPlaying() ? '⏸' : '▶'

        if (position !== null) {
            playhead.hidden = position < from || position > to
            playhead.style.left = `${percent(position)}%`

            line.words.forEach((_word, index) => {
                const start = line.marks[index]
                const end = index + 1 < line.marks.length ? line.marks[index + 1] : lineEnd(line)
                const active = index < line.marks.length && position >= start && position < end

                wordEls[index].classList.toggle('is-active', active)
                segs[index].classList.toggle('is-active', active)
            })

            if (loop && isPlaying() && position > windowOf(line).to) replay()
        }

        clockFrame = window.requestAnimationFrame(tick)
    }

    clockFrame = window.requestAnimationFrame(tick)

    // Строка в списке остаётся на виду.
    rows.querySelector<HTMLElement>('.is-current')?.scrollIntoView({ block: 'nearest' })
}

export function stopWordSync(): void {
    stopClock()
}
