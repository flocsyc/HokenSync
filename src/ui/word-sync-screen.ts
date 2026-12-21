// Экран «Разметка слов» своего текста. Каждая строка открывается с черновыми таймкодами слов (перенесёнными с такой же размеченной
// строки, а если такой нет, разложенными по слогам), которые правят на слух:
//  • выбрал слово (клик, Tab) — песня играет ровно с его таймкода, по звуку слышно, попал таймкод или нет;
//  • стрелки ← / → сдвигают таймкод, после каждого сдвига песня снова играет с него; границы можно тянуть мышью на шкале;
//  • пробел ставит таймкод выбранному слову на текущий момент (если проще услышать и нажать, чем двигать).
// Принятая строка (Enter) сразу сохраняется в тексте, поэтому выход из экрана ничего не теряет. Логика — в word-marks.ts.
import { getProgressSeconds, isPlaying, pause, play, setProgress } from '../pulsesync'
import { formatTime, parseLrc, SECTION_LABELS, serializeLrc, type LyricsLine, type SectionMark } from '../lyrics'
import { getHokenSettings } from '../hoken-settings'
import { getSavedLyrics, saveLyrics, type SavedLyrics } from '../storage'
import {
    buildMarkLines,
    clearMarks,
    confirmLine,
    copyFromRepeat,
    countMarked,
    countSkipped,
    fitToEnd,
    isDone,
    isMarked,
    layoutWords,
    lineEnd,
    markWord,
    moveLineStart,
    nudgeMark,
    restoreSnapshot,
    setWordEnd,
    shiftWords,
    snapshotOf,
    splitEqually,
    toWordLines,
    type MarkLine,
    type MarkSnapshot,
    wordEnd,
} from '../word-marks'
import { createButton, setContent } from './common'
import { openChoiceMenu, type ChoiceItem } from './choice-menu'
import { openTextDialog } from './text-dialog'
import { showDeleteConfirm } from './confirm-dialog'
import { ICONS } from './icons'
import { glideThumb, placeThumb } from './segmented'
import { uiState, clearPreviewTimers } from './state'
import { showToast } from './toast'
import { t, tLabel } from '../i18n'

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
// Отменённые правки строки: стрелка «вперёд» возвращает их. Новая правка очищает.
const future = new WeakMap<MarkLine, MarkSnapshot[]>()
const HISTORY_LIMIT = 40
let current = 0
let base: SavedLyrics | null = null
// Выбранное слово: его начало отметит пробел. Число слов в строке означает «конец последнего слова».
let selected = 0
// Что у выбранного слова сдвигают и отмечают: начало или конец (пауза после слова). Переключается клавишей E и кликом по ручке конца.
let part: 'start' | 'end' = 'start'
// Куда ведёт «Назад»: в редактор текста или в список строк (если слова открыли из списка).
let backTarget: 'text' | 'list' = 'text'
let loop = true
// Режим «Только слово»: играет лишь выбранное слово, от его начала до конца (с повтором, пока включён L).
let wordOnly = false
// Вкладка общего редактора: «Строки» (начало строки) или «Слова» (разметка слов). Данные у вкладок общие.
export type WordEditorTab = 'lines' | 'words'
let tab: WordEditorTab = 'words'
// Куда ехать содержимому при переключении вкладки: задаёт клик, читает следующая отрисовка.
let pendingTab: { from: WordEditorTab; slide: string; startedAt: number } | null = null
// Что было в тексте, когда открыли редактор, и правили ли что-нибудь с тех пор: от этого зависит вопрос при выходе.
let original: SavedLyrics | null = null
let changed = false
// Выбран проигрыш (номер записи в тексте LRC): справа правится его время. null — выбрана строка.
let breakSel: number | null = null
// Правим найденный текст (не свой): пишем его (время строк и слова) в кэш найденных текстов через эту функцию, а не в «Мои тексты».
let foundSaver: ((item: SavedLyrics) => void) | null = null
// Идёт правка текста строки (на вкладке «Строки»).
let editingText = false
let clockFrame = 0
let saveTimer = 0
// Правка проигрыша: прошлые и отменённые времена по номеру записи в тексте. Номера съезжают при вставке строки, тогда список сбрасывается.
const breakHistory = new Map<number, number[]>()
const breakFuture = new Map<number, number[]>()
// «Скрыть таймкоды слов»: что было у строки до скрытия (при выходе из строки скрытие снимается).
const draftStash = new WeakMap<MarkLine, MarkSnapshot>()
// Когда выбрали текущую строку: от этого момента область «Добавить новую строку» выезжает (и не начинает заново, если экран перерисовали).
let addOpenedAt = 0
// Для плавной перерисовки: где стояла стеклянная плашка в списке, какая строка была выбрана и как был прокручен список.
let lastGlide: { top: number; height: number } | null = null
let lastKey = ''
let listScroll = 0
// «Только слово»: конец слова считается только после того, как плеер показал позицию внутри слова. Сразу после перемотки он ещё может отдавать старую позицию (конец слова), и воспроизведение тут же вставало на паузу.
let wordEndArmed = true

// Запоминает состояние строки перед правкой.
function remember(line: MarkLine): void {
    changed = true
    future.delete(line)

    const past = history.get(line) ?? []

    past.push(snapshotOf(line))
    if (past.length > HISTORY_LIMIT) past.shift()
    history.set(line, past)
}

function stopClock(): void {
    if (clockFrame) window.cancelAnimationFrame(clockFrame)

    clockFrame = 0
}

// Откуда читать и куда писать: свой текст лежит в хранилище, найденный держим в base и пишем в кэш найденных.
function readStored(): SavedLyrics | null {
    const track = uiState.currentTrack

    if (!track) return null

    return foundSaver ? base : getSavedLyrics(track.title, track.artist)
}

function writeStored(item: SavedLyrics): boolean {
    if (!foundSaver) return saveLyrics(item)

    // Как только к найденному тексту добавили пословную разметку, он становится твоим: дальше все правки идут в свой текст,
    // а найденный остаётся в кэше таким, каким был.
    if (item.words?.length) {
        if (!saveLyrics(item)) return false

        foundSaver = null
        uiState.editingFound = false
        showToast('Текст стал твоим', 'success', t('Размеченные слова сохранены в твой текст. Найденный текст остался прежним.'))

        return true
    }

    foundSaver(item)

    return true
}

// Записывает в свой текст разметку всех подтверждённых строк. false — запись не удалась.
function persistNow(): boolean {
    window.clearTimeout(saveTimer)
    saveTimer = 0

    if (!base || !uiState.currentTrack) return false

    const latest = readStored() ?? base

    const words = toWordLines(marks)

    // Один редактор: текст WORD, пока в нём есть размеченные слова, иначе LRC.
    base = { ...latest, lrc: base.lrc, words, kind: words.length ? 'word' : 'lrc', skippedLines: marks.filter((line) => line.skipped).map((line) => line.start), savedAt: Date.now() }

    return writeStored(base)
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

    // На «Строках» играем ровно с выбранного таймкода (без захода заранее), на «Словах» с небольшим заходом перед строкой.
    setProgress(from ?? (tab === 'lines' ? line.start : windowOf(line).from))
    if (!isPlaying()) play()
}

function goTo(index: number, playFromLine = true): void {
    if (!marks.length) return

    breakSel = null
    editingText = false

    // Непроверенное время (перенесённое с повтора) уходящей строки не сохраняем.
    const leaving = marks[current]

    if (leaving) draftStash.delete(leaving)

    if (leaving?.provisional) clearMarks(leaving)

    persistNow()

    current = Math.min(Math.max(0, index), marks.length - 1)

    const line = marks[current]

    // Пустая строка: черновые таймкоды с такой же размеченной строки, а если такой нет, по слогам.
    if (!line.marks.length && !copyFromRepeat(line, marks)) layoutWords(line)
    view = null

    // Размечена не до конца: продолжаем с первого неотмеченного слова; иначе сначала.
    selected = line.provisional || line.marks.length >= line.words.length ? 0 : line.marks.length
    part = 'start'
    render()

    if (playFromLine) replay()
}

export function startWordSync(saved: SavedLyrics, lineTime?: number, fromList = false, saveFound?: (item: SavedLyrics) => void): void {
    foundSaver = saveFound ?? null
    backTarget = fromList ? 'list' : 'text'
    // Текст без слов открывается на «Строках»; из списка строк, с конкретной строки и с уже размеченными словами — на «Словах».
    tab = fromList || typeof lineTime === 'number' || saved.words?.length ? 'words' : 'lines'

    const track = uiState.currentTrack

    if (!track) return

    const lines = buildMarkLines(saved.lrc, saved.words, track.duration, saved.skippedLines)

    if (!lines.length) {
        showToast('Нет строк', 'error', t('В тексте нет строк с таймкодами. Сначала расставь таймкоды.'))

        return
    }

    clearPreviewTimers()
    marks = lines
    base = saved
    original = { ...saved }
    changed = false
    breakSel = null
    editingText = false
    breakHistory.clear()
    breakFuture.clear()
    lastGlide = null
    lastKey = ''
    listScroll = 0
    current = 0
    selected = 0
    uiState.playbackControlActive = true

    // Открыли с конкретной строки списка: начинаем с неё. Иначе с первой строки, у которой слова ещё не размечены.
    const listIndex = typeof lineTime === 'number' ? marks.findIndex((line) => Math.abs(line.start - lineTime) < 0.05) : -1
    const firstOpen = marks.findIndex((line) => !isDone(line))

    goTo(listIndex >= 0 ? listIndex : firstOpen >= 0 ? firstOpen : 0)
}

// --- Отметки ---

// Пробел: отмечает начало выбранного слова (с поправкой на реакцию) и выбирает следующее.
export function stampCurrentWord(): void {
    const line = marks[current]
    const position = getProgressSeconds()

    if (!line || position === null) return

    const moment = position - getHokenSettings().wordTapDelay / 1000

    // Выбран конец слова: пробел ставит его на текущий момент (после слова получается пауза до следующего).
    if (part === 'end' && selected < line.words.length && line.marks.length === line.words.length) {
        remember(line)

        if (!setWordEnd(line, selected, moment)) {
            history.get(line)?.pop()

            return
        }

        persistSoon()
        render()

        return
    }

    // Слово можно отметить, только если все слова перед ним отмечены: выбранное, но дальше первого неотмеченного — сводим к нему.
    const target = Math.min(selected, line.marks.length)

    remember(line)

    if (!markWord(line, target, moment)) {
        history.get(line)?.pop()

        return
    }

    selected = Math.min(target + 1, line.words.length)

    if (isMarked(line)) persistSoon()

    render()
}

// --- Начало строки ---

// Меняет время строки в LRC (запись ищем по тексту и прежнему времени) и конец предыдущей строки, который равен этому началу.
function writeLineStart(text: string, from: number, to: number): boolean {
    if (!base) return false

    const entries = parseLrc(base.lrc)
    const entry = entries.find((item) => !item.isBreak && item.text.trim() === text && typeof item.time === 'number' && Math.abs(item.time - from) < 0.006)

    if (!entry) return false

    entry.time = to
    base = { ...base, lrc: serializeLrc(entries) }

    for (const other of marks) {
        if (Math.abs(other.end - from) < 0.006 && other.start < from) other.end = Math.max(to, other.start + 0.02)
    }

    return true
}

// Сдвигает начало текущей строки (в секундах от прежнего). Слова едут вместе со строкой; соседние строки не перескакиваем.
export function nudgeLineStart(delta: number): void {
    if (breakSel !== null) {
        const time = breakTime()

        if (time !== null) setBreakTime(time + delta)

        return
    }

    const line = marks[current]

    if (line) setLineStart(line.start + delta)
}

// Ставит начало текущей строки на время (в песне).
// Предыдущая строка кончается там, где началась эта: сдвинули начало — её конец и слова подгоняются, чтобы не заходить за него.
function followPreviousEnd(from: number, to: number): void {
    const before = marks[current - 1]

    if (!before || Math.abs(before.end - from) > 0.006) return

    before.end = to
    fitToEnd(before)
}

export function setLineStart(time: number): void {
    if (breakSel !== null) {
        setBreakTime(time)

        return
    }

    const line = marks[current]

    if (!line || !base) return

    const entries = parseLrc(base.lrc)
    const index = entries.findIndex((item) => !item.isBreak && item.text.trim() === line.text && typeof item.time === 'number' && Math.abs(item.time - line.start) < 0.006)

    if (index < 0) {
        showToast('Нет времени', 'warning', t('Не нашёл эту строку в тексте: начало не сдвинуть.'))

        return
    }

    const previous = entries[index - 1]?.time
    const following = entries[index + 1]?.time
    const duration = uiState.currentTrack?.duration
    const low = typeof previous === 'number' ? previous + 0.05 : 0
    const high = (typeof following === 'number' ? following : typeof duration === 'number' && duration > 0 ? duration : Infinity) - 0.05
    const value = Math.round(Math.min(Math.max(time, low), high) * 100) / 100

    if (high < low || Math.abs(value - line.start) < 0.005) {
        if (Math.abs(value - line.start) < 0.005 && Math.abs(time - line.start) > 0.005) {
            showToast('Нет времени', 'warning', t('Рядом соседняя строка: начало дальше не сдвинуть.'))
        }

        return
    }

    remember(line)

    const from = line.start

    moveLineStart(line, value)
    writeLineStart(line.text, from, value)
    followPreviousEnd(from, value)
    view = null
    persistNow()
    render()
    replay()
}

// Начало строки на текущий момент песни (с поправкой на реакцию, как у слов).
// Проигрыш: метка ровно на текущем моменте, как на старом экране «Поставить проигрыш» (клавиша Enter).
export function stampBreak(): void {
    const position = getProgressSeconds()

    if (position === null || breakSel === null) return

    setBreakTime(position, true)
}

export function stampLineStart(): void {
    const position = getProgressSeconds()

    if (position === null) return

    if (breakSel !== null) {
        stampBreak()

        return
    }

    setLineStart(position - getHokenSettings().wordTapDelay / 1000)
}

// «Отменить» откатывает последнюю правку строки (отметку, сдвиг, перетаскивание).
export function undoWordStamp(): void {
    if (breakSel !== null) {
        stepBreakHistory(breakHistory, breakFuture)

        return
    }

    const line = marks[current]
    const snapshot = line ? history.get(line)?.pop() : undefined

    if (!line || !snapshot) return

    const ahead = future.get(line) ?? []

    ahead.push(snapshotOf(line))
    future.set(line, ahead)
    applySnapshot(line, snapshot)
}

// Стрелка «вперёд»: возвращает правку, которую только что отменили.
export function redoWordStamp(): void {
    if (breakSel !== null) {
        stepBreakHistory(breakFuture, breakHistory)

        return
    }

    const line = marks[current]
    const snapshot = line ? future.get(line)?.pop() : undefined

    if (!line || !snapshot) return

    const past = history.get(line) ?? []

    past.push(snapshotOf(line))
    history.set(line, past)
    changed = true
    applySnapshot(line, snapshot)
}

function applySnapshot(line: MarkLine, snapshot: MarkSnapshot): void {
    const startBefore = line.start

    restoreSnapshot(line, snapshot)
    if (Math.abs(line.start - startBefore) > 1e-9) {
        writeLineStart(line.text, startBefore, line.start)
        followPreviousEnd(startBefore, line.start)
    }
    selected = Math.min(selected, line.words.length)
    persistSoon()
    render()
}

export function selectWord(index: number, listen = false): void {
    const line = marks[current]

    if (!line) return

    if (index !== selected) part = 'start'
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
    wordEndArmed = false

    if (selected < line.words.length && part === 'start') replay(line.marks[selected])
    else if (selected < line.words.length) replay(Math.max(0, wordEnd(line, selected) - END_LEAD_IN_SECONDS))
    else replay(Math.max(0, lineEnd(line) - END_LEAD_IN_SECONDS))
}

// Выбрать, что двигать у слова: начало или конец (клик по ручке конца).
// Сдвиг выбранной границы и проигрывание с неё: результат слышно сразу.
export function nudgeSelected(delta: number): void {
    const line = marks[current]

    if (!line) return

    remember(line)

    let changed = false

    if (part === 'end' && selected < line.words.length && line.marks.length === line.words.length) {
        const before = wordEnd(line, selected)

        setWordEnd(line, selected, before + delta)
        changed = Math.abs(wordEnd(line, selected) - before) > 1e-9
    } else {
        changed = nudgeMark(line, selected, delta)
    }

    if (!changed) {
        history.get(line)?.pop()

        return
    }

    persistSoon()
    render()
    replayAtSelected(line)
}

// «Поровну»: время строки делится между словами поровну (у 3 слов за 9 секунд каждому по 3).
export function equalLine(): void {
    const line = marks[current]

    if (!line) return

    remember(line)

    if (!splitEqually(line)) {
        history.get(line)?.pop()
        showToast('Нет времени', 'warning', t('У строки слишком мало времени до следующей: делить нечего.'))

        return
    }

    selected = 0
    part = 'start'
    persistSoon()
    render()
    replay()
}

// «Скрыть таймкоды слов»: две позиции. Скрыто: таймкоды слов строки убраны, можно размечать с нуля. Показано: прежние таймкоды на месте.
export function toggleDraftWords(): void {
    const line = marks[current]

    if (!line) return

    const stash = draftStash.get(line)

    if (stash) {
        draftStash.delete(line)
        remember(line)
        applySnapshot(line, stash)
        replay()

        return
    }

    if (!line.marks.length) return

    remember(line)
    draftStash.set(line, snapshotOf(line))
    clearMarks(line)
    selected = 0
    part = 'start'
    view = null
    persistSoon()
    render()
}

export function acceptLine(): void {
    const line = marks[current]

    if (!line) return

    if (line.marks.length === line.words.length) {
        confirmLine(line)
        changed = true
    }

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
    part = 'start'
    render()
    replay()
}

// Сдвигает все слова строки сразу на одно расстояние (Alt + стрелки и «двигатель» на шкале).
export function shiftLineWords(delta: number): void {
    const line = marks[current]

    if (!line || tab !== 'words' || breakSel !== null) return

    remember(line)

    if (shiftWords(line, delta) === 0) {
        history.get(line)?.pop()

        return
    }

    persistSoon()
    render()
    replayAtSelected(line)
}

export function toggleLoop(): void {
    loop = !loop
    render()
}

// «Только слово»: песня играет выбранное слово от начала до конца и дальше не идёт (по кругу, если включён повтор L).
export function toggleWordOnly(): void {
    wordOnly = !wordOnly
    render()

    const line = marks[current]

    if (wordOnly && line && tab === 'words') replayAtSelected(line)
}

export function previousWordLine(): void {
    goTo(current - 1)
}

export function nextWordLine(): void {
    goTo(current + 1)
}

// Играет: пауза. Стоит: начинаем снова с таймкода (начало строки на «Строках», выбранное слово на «Словах»), а не с того места, где остановились.
export function pausePlayWordSync(): void {
    if (isPlaying()) {
        pause()

        return
    }

    const line = marks[current]

    if (!line) return

    if (breakSel !== null) replay(breakTime() ?? line.start)
    else if (tab === 'lines') replay(line.start)
    else replayAtSelected(line)
}

export function replayWordLine(): void {
    const time = breakSel !== null ? breakTime() : null

    replay(time ?? undefined)
}

// Клавиши экрана. true — клавиша обработана (keyboard.ts не даёт ей идти дальше).
// На вкладке «Строки» слов не видно, поэтому клавиши слов (Tab, E, R, T) ничего не делают, а стрелки правят начало строки так же, как на экране проверки.
const LINE_STEP = 0.1
const LINE_STEP_FINE = 0.05

function handleLinesKey(event: KeyboardEvent): boolean {
    switch (event.code) {
        case 'Enter':
        case 'NumpadEnter':
            if (breakSel !== null) stampBreak()
            else nextFromLines()

            return true
        case 'ArrowLeft':
        case 'ArrowRight':
            nudgeLineStart((event.code === 'ArrowLeft' ? -1 : 1) * (event.shiftKey ? LINE_STEP_FINE : LINE_STEP))

            return true
        case 'Tab':
        case 'KeyT':
        case 'KeyW':
            return true
        case 'KeyR':
            // Shift+R сбрасывает слова, а на «Строках» слов не видно: только простой R (проиграть строку сначала) идёт дальше
            return event.shiftKey
        default:
            return false
    }
}

export function handleWordSyncKey(event: KeyboardEvent): boolean {
    if (tab === 'lines' && handleLinesKey(event)) return true

    switch (event.code) {
        case 'Space':
            pausePlayWordSync()

            return true
        case 'KeyT':
            stampCurrentWord()

            return true
        case 'Enter':
        case 'NumpadEnter':
            acceptLine()

            return true
        case 'Tab':
            selectNextWord(event.shiftKey ? -1 : 1)

            return true
        case 'ArrowLeft':
        case 'ArrowRight':
            if (event.altKey) shiftLineWords((event.code === 'ArrowLeft' ? -1 : 1) * (event.shiftKey ? STEP_FINE : STEP))
            else nudgeSelected((event.code === 'ArrowLeft' ? -1 : 1) * (event.shiftKey ? STEP_FINE : STEP))

            return true
        case 'ArrowUp':
            previousWordLine()

            return true
        case 'ArrowDown':
            nextWordLine()

            return true
        case 'KeyR':
            if (event.shiftKey) resetLine()
            else replayWordLine()

            return true
        case 'KeyP':
            pausePlayWordSync()

            return true
        case 'BracketLeft':
        case 'BracketRight':
            nudgeLineStart((event.code === 'BracketLeft' ? -1 : 1) * (event.shiftKey ? STEP_FINE : STEP))

            return true
        case 'KeyS':
            stampLineStart()

            return true
        case 'KeyL':
            toggleLoop()

            return true
        case 'KeyW':
            toggleWordOnly()

            return true
        default:
            return false
    }
}

// Что считается содержимым разметки при сравнении: текст со временем, слова и строки «без слов».
function contentKey(item: SavedLyrics | null | undefined): string {
    return JSON.stringify([item?.lrc ?? '', item?.words ?? [], item?.skippedLines ?? []])
}

// Выход из разметки (Назад, Esc, меню): если правили, спрашиваем, сохранить ли. Правки пишутся по мере работы,
// поэтому «Не сохранять» возвращает текст таким, каким он был при открытии редактора.
export function exitWordSync(): void {
    if (editingText) {
        editingText = false
        render()

        return
    }

    requestLeave()
}

function requestLeave(target: 'text' | 'list' = backTarget): void {
    const track = uiState.currentTrack
    const line = marks[current]

    if (!original || !track) {
        finish(false, target)

        return
    }

    // Черновые таймкоды открытой строки правкой не считаются.
    if (line?.provisional) clearMarks(line)

    persistNow()

    const restore = (): void => void writeStored(original as SavedLyrics)
    const differs = contentKey(readStored()) !== contentKey(original)

    // Только смотрели: ничего не спрашиваем, а то, что записалось само (например, пересчёт слов), возвращаем как было.
    if (!changed || !differs) {
        if (differs) restore()

        finish(false, target, false)

        return
    }

    showDeleteConfirm(() => finish(true, target), {
        title: t('Сохранить изменения?'),
        descriptionBefore: t('Ты правил разметку этого текста. Если не сохранять, вернётся то, что было при открытии редактора.'),
        highlightedText: '',
        descriptionAfter: '',
        icon: '💾',
        confirmLabel: t('Сохранить'),
        confirmTone: 'primary',
        discardLabel: t('Не сохранять'),
        onDiscard: () => {
            restore()
            finish(false, target, false)
        },
    })
}

// save = false: выходим без записи (правки уже отброшены или их не было).
function finish(announce = true, target: 'text' | 'list' = backTarget, save = true): void {
    stopClock()

    const line = marks[current]

    if (save) {
        if (line?.provisional) clearMarks(line)

        if (!persistNow()) showToast('Не сохранилось', 'error', t('Не удалось записать разметку слов. Проверь место в хранилище.'))
        else if (announce && foundSaver) showToast('Правка сохранена', 'success', t('Изменения найденного текста записаны.'))
        else if (announce) showToast('Разметка сохранена', 'success', t('Размечено строк: {n}', { n: countMarked(marks) }))
    }

    if (isPlaying()) pause()

    uiState.playbackControlActive = false

    const track = uiState.currentTrack
    const saved = track ? readStored() ?? base : base

    if (saved && target === 'list') uiState.navigation.startSavedResync(saved)
    else uiState.navigation.showTextEditor()
}

// Переключение вкладок: содержимое уходит в сторону, плашка перетекает, новое содержимое выезжает с другой стороны.
function playLeave(direction: 'left' | 'right'): Promise<void> {
    const items = uiState.content ? Array.from(uiState.content.children).filter((item) => !item.classList.contains('hs-ed-bar')) : []
    const finished: Array<Promise<unknown>> = []

    for (const item of items) {
        item.classList.remove('hokensync-slide-from-left', 'hokensync-slide-from-right')
        item.classList.add(`hokensync-leave-${direction}`)

        const animations = (item as Element & { getAnimations?: () => Animation[] }).getAnimations?.() ?? []

        for (const animation of animations) finished.push(animation.finished.catch(() => undefined))
    }

    return Promise.all(finished).then(() => undefined)
}

const TAB_ORDER: WordEditorTab[] = ['lines', 'words']
let tabSwitching = false

function switchTab(next: WordEditorTab, tabs: HTMLElement, thumb: HTMLElement): void {
    if (tab === next || tabSwitching) return

    tabSwitching = true

    const from = tab
    const clickedAt = performance.now()
    const toWords = next === 'words'

    tabs.dataset.active = next
    glideThumb(thumb, TAB_ORDER.length, TAB_ORDER.indexOf(from), TAB_ORDER.indexOf(next))

    for (const item of tabs.querySelectorAll('.hokensync-tab')) item.classList.toggle('active', (item as HTMLElement).dataset.tab === next)

    void playLeave(toWords ? 'left' : 'right').then(() => {
        tabSwitching = false

        if (!tabs.isConnected) return

        pendingTab = { from, slide: toWords ? 'hokensync-slide-from-right' : 'hokensync-slide-from-left', startedAt: clickedAt }
        tab = next
        if (toWords) breakSel = null
        editingText = false
        render()
    })
}

const TAB_ICONS: Record<WordEditorTab, string> = {
    lines: '<svg class="hokensync-tab-icon" viewBox="0 0 28 28" aria-hidden="true"><path d="M6 8h16M6 14h16M6 20h10"/></svg>',
    words: '<svg class="hokensync-tab-icon" viewBox="0 0 28 28" aria-hidden="true"><path d="M5 9h5M13 9h4M20 9h3M5 15h3M11 15h6M20 15h3M5 21h6M14 21h3"/></svg>',
}

// Подсказки по клавишам: клавиши выделены отдельно от текста.
const HELP_WORDS: Array<[string[], string]> = [
    [['Space'], 'Пауза и продолжение повтора'],
    [['T'], 'Поставить таймкод слову на текущий момент'],
    [['←', '→'], 'Сдвинуть таймкод выбранного слова (Shift — мельче)'],
    [['Tab'], 'Выбрать следующее слово (Shift+Tab — предыдущее)'],
    [['Enter'], 'Принять строку и перейти к следующей'],
    [['↑', '↓'], 'Предыдущая и следующая строка'],
    [['[', ']'], 'Начало строки раньше или позже'],
    [['S'], 'Начало строки на текущий момент'],
    [['Alt', '←', '→'], 'Сдвинуть все слова строки сразу (Shift — мельче)'],
    [['R'], 'Проиграть строку сначала'],
    [['Shift', 'R'], 'Сбросить строку'],
    [['L'], 'Включить или выключить повтор строки по кругу'],
    [['W'], 'Играть только выбранное слово (от начала до конца; с L по кругу)'],
    [['Мышь'], 'Клик или перетаскивание по линейке внизу шкалы — перемотка, границы слов можно тянуть мышью'],
]

const HELP_LINES: Array<[string[], string]> = [
    [['Space'], 'Пауза и продолжение повтора'],
    [['←', '→'], 'Сдвинуть начало строки на 0,10 с (Shift — на 0,05 с)'],
    [['S'], 'Начало строки на текущий момент'],
    [['Enter'], 'Следующая строка'],
    [['↑', '↓'], 'Предыдущая и следующая строка'],
    [['L'], 'Включить или выключить повтор строки по кругу'],
    [['R'], 'Проиграть строку сначала'],
]

// Строки списка слева: строки текста (у каждой своя разметка слов) и проигрыши между ними. Конец песни показывается не отдельной строкой.
interface ListEntry {
    kind: 'line' | 'break'
    entry: number
    mark: number
    time: number
    // Сколько строк текста (без проигрышей) стоит перед этой записью: так хранятся метки частей.
    ordinal: number
}

function listEntries(): ListEntry[] {
    if (!base) return []

    const entries = parseLrc(base.lrc)
    const result: ListEntry[] = []
    let lastText = -1

    entries.forEach((entry, index) => {
        if (!entry.isBreak && typeof entry.time === 'number') lastText = index
    })

    let endIndex = -1

    for (let index = lastText + 1; lastText >= 0 && index < entries.length; index += 1) {
        if (entries[index].isBreak) {
            endIndex = index

            break
        }
    }

    let ordinal = 0
    let textSeen = 0

    entries.forEach((entry, index) => {
        const before = textSeen

        if (!entry.isBreak) textSeen += 1

        if (typeof entry.time !== 'number' || !Number.isFinite(entry.time)) return

        if (entry.isBreak) {
            if (index !== endIndex) result.push({ kind: 'break', entry: index, mark: -1, time: entry.time, ordinal: before })

            return
        }

        // Те же строки, что берёт buildMarkLines: с буквами или цифрами.
        if (!entry.text.trim() || !/[\p{L}\p{N}]/u.test(entry.text)) return

        result.push({ kind: 'line', entry: index, mark: ordinal, time: entry.time, ordinal: before })
        ordinal += 1
    })

    return result
}

function breakTime(): number | null {
    if (breakSel === null || !base) return null

    const entry = parseLrc(base.lrc)[breakSel]

    return entry?.isBreak && typeof entry.time === 'number' ? entry.time : null
}

// После правки текста или времени строки собираем строки заново: слова подтверждённых строк берутся из сохранённой разметки.
function rebuildMarks(): void {
    if (!base) return

    marks = buildMarkLines(base.lrc, base.words, uiState.currentTrack?.duration, base.skippedLines)
    current = Math.min(current, Math.max(marks.length - 1, 0))
    view = null
}

function setBreakTime(time: number, strict = false): void {
    if (breakSel === null || !base) return

    persistNow()

    const entries = parseLrc(base.lrc)
    const entry = entries[breakSel]

    if (!entry?.isBreak || typeof entry.time !== 'number') return

    const previous = entries.slice(0, breakSel).reverse().find((item) => typeof item.time === 'number')?.time
    const following = entries.slice(breakSel + 1).find((item) => typeof item.time === 'number')?.time
    const duration = uiState.currentTrack?.duration
    const low = typeof previous === 'number' ? previous + 0.05 : 0
    const high = (typeof following === 'number' ? following : typeof duration === 'number' && duration > 0 ? duration : Infinity) - 0.05
    // Метка на текущем моменте: вне промежутка между соседними строками не ставим, а говорим об этом.
    if (strict && (time < low || time > high)) {
        showToast('Нет времени', 'warning', t('Момент проигрыша должен находиться после этой строки и до следующей.'))

        return
    }

    const value = Math.round(Math.min(Math.max(time, low), high) * 100) / 100

    if (high < low || Math.abs(value - entry.time) < 0.005) {
        if (Math.abs(value - entry.time) < 0.005 && Math.abs(time - entry.time) > 0.005) {
            showToast('Нет времени', 'warning', t('Рядом соседняя строка: начало дальше не сдвинуть.'))
        }

        return
    }

    const past = breakHistory.get(breakSel) ?? []

    past.push(entry.time)
    if (past.length > HISTORY_LIMIT) past.shift()
    breakHistory.set(breakSel, past)
    breakFuture.delete(breakSel)
    writeBreakTime(entries, breakSel, value)
}

// Записывает время проигрыша и перерисовывает экран; историю правок ведёт тот, кто вызвал.
function writeBreakTime(entries: LyricsLine[], index: number, value: number): void {
    if (!base) return

    entries[index].time = value
    base = { ...base, lrc: serializeLrc(entries) }
    changed = true
    writeStored(base)
    rebuildMarks()
    render()
    replay(value)
}

// Отмена и возврат времени проигрыша: берём время из одного списка, текущее кладём в другой.
function stepBreakHistory(from: Map<number, number[]>, to: Map<number, number[]>): void {
    if (breakSel === null || !base) return

    const value = from.get(breakSel)?.pop()

    if (value === undefined) return

    persistNow()

    const entries = parseLrc(base.lrc)
    const entry = entries[breakSel]

    if (!entry?.isBreak || typeof entry.time !== 'number') return

    const ahead = to.get(breakSel) ?? []

    ahead.push(entry.time)
    to.set(breakSel, ahead)
    writeBreakTime(entries, breakSel, value)
}

function removeBreak(): void {
    if (breakSel === null || !base) return

    breakHistory.clear()
    breakFuture.clear()

    persistNow()

    const entries = parseLrc(base.lrc)

    if (!entries[breakSel]?.isBreak) return

    entries.splice(breakSel, 1)
    base = { ...base, lrc: serializeLrc(entries) }
    changed = true
    writeStored(base)
    breakSel = null
    rebuildMarks()
    showToast('Проигрыш удалён', 'delete', t('Подсветка строки снова продлится до следующей.'))
    render()
}

// Выбрали проигрыш в списке: справа правится его время, песня играет с него.
function selectBreak(entry: number, time: number): void {
    const leaving = marks[current]

    if (leaving?.provisional) clearMarks(leaving)

    persistNow()
    breakSel = entry
    editingText = false
    tab = 'lines'
    render()
    replay(time)
}

// Следующая строка после выбранной (после проигрыша: первая строка с началом позже него).
function nextFromLines(): void {
    const time = breakSel !== null ? breakTime() : null
    const next = time !== null ? marks.findIndex((line) => line.start > time) : current + 1

    if (next < 0 || next >= marks.length) finish()
    else goTo(next)
}

// Новый текст строки. Слова этой строки теряют разметку (текст другой), остальное остаётся.
function renameCurrentLine(text: string): void {
    const line = marks[current]
    const clean = text.replace(/\s+/g, ' ').trim()

    if (!line || !base) return

    if (!clean) {
        showToast('Пустая строка', 'warning', t('Текст строки не должен быть пустым.'))

        return
    }

    if (clean === line.text) {
        editingText = false
        render()

        return
    }

    persistNow()

    const entries = parseLrc(base.lrc)
    const entry = entries.find((item) => !item.isBreak && item.text.trim() === line.text && typeof item.time === 'number' && Math.abs(item.time - line.start) < 0.006)

    if (!entry) {
        showToast('Нет времени', 'warning', t('Не нашёл эту строку в тексте: начало не сдвинуть.'))

        return
    }

    entry.text = clean
    base = { ...base, lrc: serializeLrc(entries) }
    changed = true
    writeStored(base)

    const start = line.start

    editingText = false
    rebuildMarks()

    const index = marks.findIndex((item) => Math.abs(item.start - start) < 0.006)

    goTo(index >= 0 ? index : current, false)
}

// Выезд области «Добавить новую строку»: пауза и длительность (мс), как в CSS.
const ADD_OUT_DELAY = 0
const ADD_OUT_TOTAL = 300

// Номер записи текущей строки в тексте LRC (-1 — не нашли).
function currentEntryIndex(entries: LyricsLine[]): number {
    const line = marks[current]

    if (!line) return -1

    return entries.findIndex((item) => !item.isBreak && item.text.trim() === line.text && typeof item.time === 'number' && Math.abs(item.time - line.start) < 0.006)
}

// Новая строка получает время посередине между соседями; точнее его правят на вкладке «Строки», куда мы сразу и переходим.
// afterEntry: номер записи, после которой вставляем (-1 — в самое начало).
function insertNewLine(afterEntry: number, text: string): boolean {
    const value = text.replace(/\s+/g, ' ').trim()

    if (!base) return false

    if (!value) {
        showToast('Строка не может быть пустой', 'warning', t('Введи текст строки или нажми Esc.'))

        return false
    }

    persistNow()

    const entries = parseLrc(base.lrc)
    const previous = afterEntry < 0 ? 0 : entries[afterEntry]?.time

    if (typeof previous !== 'number') return false

    const next = entries.slice(afterEntry + 1).find((item) => typeof item.time === 'number')?.time
    const duration = uiState.currentTrack?.duration
    const room = typeof duration === 'number' && duration > previous ? duration - previous : 4
    const time = Math.round((typeof next === 'number' ? previous + (next - previous) / 2 : previous + Math.min(2, room / 2)) * 100) / 100
    // Метки, стоявшие перед следующей строкой, остаются при ней: сдвигаем их номера.
    const ordinal = entries.slice(0, afterEntry + 1).filter((item) => !item.isBreak).length
    const shiftFrom = afterEntry < 0 ? 1 : ordinal
    const sections = (base.sections ?? []).map((mark) => ({ ...mark, before: mark.before >= shiftFrom ? mark.before + 1 : mark.before }))

    entries.splice(afterEntry + 1, 0, { text: value, time })
    base = { ...base, lrc: serializeLrc(entries), sections }
    changed = true
    writeStored(base)
    breakHistory.clear()
    breakFuture.clear()
    breakSel = null
    editingText = false
    rebuildMarks()
    tab = 'lines'
    showToast('Строка добавлена', 'success', t('Теперь поправь её таймкод.'))

    const index = marks.findIndex((item) => item.text === value && Math.abs(item.start - time) < 0.006)

    goTo(index >= 0 ? index : current)

    return true
}

function labelWithNumber(baseLabel: string, sections: SectionMark[], ignore = -1): string {
    if (baseLabel !== 'Куплет') return baseLabel

    const verses = sections.filter((mark, position) => position !== ignore && /^Куплет/i.test(mark.label)).length

    return `Куплет ${verses + 1}`
}

function commitSections(sections: SectionMark[]): void {
    if (!base) return

    base = { ...base, sections }
    changed = true
    writeStored(base)
    render()
}

// Метка части ставится перед текущей строкой (прямо над ней, под уже стоящими там метками).
function addSection(baseLabel: string): void {
    if (!base || breakSel !== null) return

    persistNow()

    const entries = parseLrc(base.lrc)
    const index = currentEntryIndex(entries)

    if (index < 0) return

    const sections = (base.sections ?? []).map((mark) => ({ ...mark }))
    const ordinal = entries.slice(0, index).filter((item) => !item.isBreak).length
    const label = labelWithNumber(baseLabel, sections)
    let position = sections.length

    for (let i = sections.length - 1; i >= 0; i -= 1) {
        if (sections[i].before <= ordinal) break

        position = i
    }

    sections.splice(position, 0, { before: ordinal, label })
    showToast('Метка добавлена', 'success', t('{label}. В LRC она не попадает.', { label: tLabel(label) }))
    commitSections(sections)
}

function replaceSection(position: number, baseLabel: string): void {
    if (!base) return

    persistNow()

    const sections = (base.sections ?? []).map((mark) => ({ ...mark }))
    const mark = sections[position]

    if (!mark) return

    const label = labelWithNumber(baseLabel, sections, position)

    if (label === mark.label) return

    mark.label = label
    showToast('Метка изменена', 'info', tLabel(label))
    commitSections(sections)
}

function removeSection(position: number): void {
    if (!base) return

    persistNow()

    const sections = (base.sections ?? []).map((mark) => ({ ...mark }))
    const [mark] = sections.splice(position, 1)

    if (!mark) return

    showToast('Метка удалена', 'delete', tLabel(mark.label))
    commitSections(sections)
}

function openSectionMenu(anchor: HTMLElement, position: number): void {
    const current = base?.sections?.[position]?.label ?? ''

    openChoiceMenu(anchor, [
        { label: t('Сейчас: {value}', { value: tLabel(current) }), heading: true, onPick: () => {} },
        ...SECTION_LABELS.map((label) => ({ label, onPick: () => replaceSection(position, label) })),
        { label: t('Удалить метку'), plain: true, separator: true, danger: true, badge: '×', onPick: () => removeSection(position) },
    ])
}

// «Изменить текст строки» из меню «+»: окно по центру экрана.
function startEditText(): void {
    const line = marks[current]

    if (breakSel !== null || !line) return

    openTextDialog({
        title: t('Изменить текст строки'),
        description: t('У этой строки сбросится разметка слов, остальные не изменятся.'),
        value: line.text,
        placeholder: t('Текст строки'),
        hint: t('Enter — применить, Esc — отмена'),
        confirmLabel: t('Применить'),
        onSubmit: (value) => {
            renameCurrentLine(value)

            return value.trim() !== ''
        },
    })
}

// Область «Добавить новую строку» в списке слева: по клику у кнопки открывается окно с полем ввода. Новая строка встаёт после записи afterEntry.
// elapsed: сколько мс назад выбрали строку (область выезжает вниз, перерисовка не должна начинать выезд заново); null — без выезда.
function createAddArea(afterEntry: number, elapsed: number | null = null): HTMLElement {
    const area = document.createElement('div')
    const button = document.createElement('button')
    const caption = document.createElement('span')

    area.className = `hs-ws-add ${afterEntry < 0 ? 'is-first' : 'is-after'}`

    if (elapsed !== null) {
        area.classList.add('is-new')
        area.style.animationDelay = `${ADD_OUT_DELAY - elapsed}ms`
    }

    button.type = 'button'
    button.className = 'hs-ws-add-btn'
    button.innerHTML = ICONS.plus
    caption.textContent = t('Добавить новую строку')
    button.appendChild(caption)
    button.addEventListener('click', () => {
        openTextDialog({
            title: t('Добавить новую строку'),
            description: afterEntry < 0 ? t('Строка встанет в самое начало текста.') : t('Строка встанет после выбранной. Время поставим посередине между соседними строками, потом его можно поправить.'),
            placeholder: t('Текст новой строки'),
            hint: t('Enter — добавить, Esc — отмена'),
            confirmLabel: t('Добавить'),
            onSubmit: (value) => insertNewLine(afterEntry, value),
        })
    })
    area.appendChild(button)

    return area
}

// Заголовок метки части в списке: клик — заменить на другую или удалить.
function createSectionRow(mark: SectionMark, position: number): HTMLElement {
    const row = document.createElement('button')
    const label = document.createElement('span')

    row.type = 'button'
    row.className = 'hs-ws-section hs-ed-tipbtn'
    row.dataset.hsTipTitle = t('Изменить метку')
    row.dataset.hsTip = t('Заменить на другую или удалить.')
    label.textContent = tLabel(mark.label)
    row.appendChild(label)
    row.addEventListener('click', () => openSectionMenu(row, position))

    return row
}

// Стеклянная плашка под выбранной строкой списка: при смене строки плавно переезжает со старого места на новое.
function placeGlide(rows: HTMLElement, glide: HTMLElement, animate: boolean): void {
    const row = rows.querySelector<HTMLElement>('.is-current')

    rows.scrollTop = animate ? listScroll : 0

    if (!row) {
        glide.style.opacity = '0'
        lastGlide = null

        return
    }

    const target = { top: row.offsetTop, height: row.offsetHeight }

    // Выбранная строка остаётся на виду.
    if (target.top < rows.scrollTop) rows.scrollTop = Math.max(0, target.top - 6)
    else if (target.top + target.height > rows.scrollTop + rows.clientHeight) rows.scrollTop = target.top + target.height - rows.clientHeight + 6

    if (animate && lastGlide) {
        glide.style.transition = 'none'
        glide.style.top = `${lastGlide.top}px`
        glide.style.height = `${lastGlide.height}px`
        void glide.offsetHeight
        glide.style.transition = ''
    } else {
        glide.classList.add('is-new')
    }

    glide.style.top = `${target.top}px`
    glide.style.height = `${target.height}px`
    lastGlide = target
}

// Кнопка воспроизведения с картинкой вместо текста: размер не меняется при смене «играть» и «пауза».
const ICON_PLAY = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.5v13a1 1 0 0 0 1.5.86l10.5-6.5a1 1 0 0 0 0-1.72L9.5 4.64A1 1 0 0 0 8 5.5z"/></svg>'
const ICON_PAUSE = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="6" y="5" width="4.5" height="14" rx="1.2"/><rect x="13.5" y="5" width="4.5" height="14" rx="1.2"/></svg>'

// Значки-инструменты под строкой со словом и таймкодами: вместо подписей картинка, пояснение в подсказке.
const toolIcon = (body: string): string => `<svg viewBox="0 0 24 24" aria-hidden="true">${body}</svg>`
const TOOL_ICONS = {
    equal: toolIcon('<rect x="3" y="9" width="5" height="6" rx="1"/><rect x="9.5" y="9" width="5" height="6" rx="1"/><rect x="16" y="9" width="5" height="6" rx="1"/>'),
    eye: toolIcon('<path d="M2 12s3.6-6.5 10-6.5S22 12 22 12s-3.6 6.5-10 6.5S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>'),
    eyeOff: toolIcon('<path d="M2 12s3.6-6.5 10-6.5S22 12 22 12s-3.6 6.5-10 6.5S2 12 2 12z"/><circle cx="12" cy="12" r="3"/><path d="M4 4l16 16"/>'),
    loop: toolIcon('<path d="M17 3l3 3-3 3"/><path d="M4 11V9a3 3 0 0 1 3-3h13"/><path d="M7 21l-3-3 3-3"/><path d="M20 13v2a3 3 0 0 1-3 3H4"/>'),
    only: toolIcon('<path d="M8 5H5v14h3M16 5h3v14h-3"/><path d="M10 12h4"/>'),
    back: toolIcon('<path d="M14 6l-6 6 6 6"/>'),
    backBig: toolIcon('<path d="M12 6l-6 6 6 6M18 6l-6 6 6 6"/>'),
    forward: toolIcon('<path d="M10 6l6 6-6 6"/>'),
    forwardBig: toolIcon('<path d="M6 6l6 6-6 6M12 6l6 6-6 6"/>'),
}

// Значок проигрыша: волна из столбиков вместо ноты.
const BREAK_ICON = '<svg class="hs-brk-ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 10v4M8 7v10M12 4v16M16 8v8M20 11v2"/></svg>'

function createIconButton(icon: string, title: string, text: string, onClick: () => void, keys: string[] = [], className = ''): HTMLButtonElement {
    const button = createButton('', onClick, `hs-ed-iconbtn ${className}`.trim())

    button.innerHTML = icon
    button.setAttribute('aria-label', title)
    button.dataset.hsTipTitle = title
    button.dataset.hsTip = text

    if (keys.length > 0) button.dataset.hsTipKeys = keys.join('|')

    return button
}

function syncPlayIcon(button: HTMLElement): void {
    const state = isPlaying() ? 'pause' : 'play'

    if (button.dataset.state === state) return

    button.dataset.state = state
    button.innerHTML = state === 'pause' ? ICON_PAUSE : ICON_PLAY
    button.setAttribute('aria-label', t(state === 'pause' ? 'Пауза' : 'Играть'))
}

const HELP_BREAK: Array<[string[], string]> = [
    [['Enter'], 'Поставить проигрыш на текущий момент'],
    [['Space'], 'Пауза и продолжение повтора'],
    [['←', '→'], 'Сдвинуть начало строки на 0,10 с (Shift — на 0,05 с)'],
    [['L'], 'Включить или выключить повтор строки по кругу'],
    [['R'], 'Проиграть строку сначала'],
]

function createHelp(): HTMLElement {
    const wrap = document.createElement('div')
    const button = document.createElement('button')
    const panel = document.createElement('div')

    wrap.className = 'hs-ed-helpwrap'
    button.type = 'button'
    button.className = 'hokensync-btn hs-ed-help'
    button.textContent = '?'
    button.setAttribute('aria-label', t('Подсказки по клавишам'))
    panel.className = 'hs-ed-helppanel'
    panel.setAttribute('role', 'tooltip')

    for (const [keys, text] of breakSel !== null ? HELP_BREAK : tab === 'words' ? HELP_WORDS : HELP_LINES) {
        const row = document.createElement('div')
        const caps = document.createElement('span')
        const label = document.createElement('span')

        row.className = 'hs-ed-helprow'
        caps.className = 'hs-ed-helpkeys'
        label.textContent = t(text)

        for (const key of keys) {
            const cap = document.createElement('kbd')

            cap.textContent = key === 'Мышь' ? t(key) : key
            caps.appendChild(cap)
        }

        row.append(caps, label)
        panel.appendChild(row)
    }

    wrap.append(button, panel)

    return wrap
}

// Ползунок начала строки, как на экране проверки: ±15 с вокруг текущего времени, чёрточки — соседние строки. Отпустил — играет строка.
const SLIDER_RANGE_SEC = 15
const COARSE_STEPS = [-10, -5, -1, 1, 5, 10]

function createTimeSlider(start: number, neighbours: number[], timeLabel: HTMLElement, commit: (time: number) => void, readBack: () => number | null): HTMLDivElement {
    const duration = uiState.currentTrack?.duration
    const min = Math.max(0, start - SLIDER_RANGE_SEC)
    const upper = start + SLIDER_RANGE_SEC
    const max = typeof duration === 'number' && duration > 0 ? Math.max(min + 1, Math.min(duration, upper)) : upper

    const wrap = document.createElement('div')
    const track = document.createElement('div')
    const input = document.createElement('input')
    const ticks = document.createElement('div')
    const label = document.createElement('span')

    wrap.id = 'hokensync-seekbar'
    track.className = 'hokensync-seek-track'
    ticks.className = 'hokensync-seek-marks'
    label.className = 'hokensync-seek-total'

    input.type = 'range'
    input.min = String(min)
    input.max = String(max)
    input.step = '0.05'
    input.value = String(start)
    input.setAttribute('aria-label', t('Сдвиг таймкода'))

    const refresh = (): void => {
        const value = Number(input.value)

        input.style.setProperty('--seek-progress', `${((value - min) / (max - min)) * 100}%`)
        label.textContent = formatTime(value)
        timeLabel.textContent = t('Таймкод: {time}', { time: formatTime(value) })
    }

    for (const neighbour of neighbours) {
        if (neighbour < min || neighbour > max) continue

        const tick = document.createElement('span')

        tick.className = 'hokensync-seek-mark'
        tick.style.left = `${((neighbour - min) / (max - min)) * 100}%`
        ticks.appendChild(tick)
    }

    input.addEventListener('pointerdown', () => {
        window.addEventListener('pointerup', () => input.blur(), { once: true })
    })
    input.addEventListener('input', refresh)
    input.addEventListener('change', () => {
        commit(Number(input.value))

        // Дальше соседней строки время не уходит: если не сдвинулось, ползунок возвращаем на место.
        input.value = String(readBack() ?? start)
        refresh()
    })

    refresh()
    track.append(input, ticks)
    wrap.append(track, label)

    return wrap
}

function render(): void {
    const content = uiState.content
    const line = marks[current]

    if (!content || !line) return

    // Перерисовка внутри открытого редактора: экран не мигает заново, плашка в списке плавно переезжает, а правая часть проявляется.
    const reentered = uiState.currentMode === 'word-sync' && Boolean(content.querySelector('.hs-ed-body'))

    if (reentered) listScroll = content.querySelector<HTMLElement>('.hs-ws-rows')?.scrollTop ?? listScroll

    uiState.currentMode = 'word-sync'
    stopClock()
    setContent()

    if (reentered && !pendingTab) content.classList.add('hokensync-no-enter')

    const selectionKey = breakSel !== null ? `b${breakSel}` : `l${current}`
    const swap = reentered && !pendingTab && selectionKey !== lastKey

    lastKey = selectionKey

    if (swap) addOpenedAt = performance.now()

    const addElapsed = performance.now() - addOpenedAt < ADD_OUT_TOTAL ? performance.now() - addOpenedAt : null
    // Окно шире обычного, пока открыт редактор: другие экраны снимают класс в setContent().
    document.getElementById('hokensync-window')?.classList.add('hokensync-wide')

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
    // На «Строках» считаются строки с таймкодом начала (слова там не важны), на «Словах» размеченные слова.
    progress.textContent = tab === 'lines'
        ? t('Строка {a} из {b}, размечено строк {n}', { a: current + 1, b: marks.length, n: marks.length })
        : countSkipped(marks)
        ? t('Строка {a} из {b}, размечено {n}, без слов {m}', { a: current + 1, b: marks.length, n: countMarked(marks), m: countSkipped(marks) })
        : t('Строка {a} из {b}, размечено {n}', { a: current + 1, b: marks.length, n: countMarked(marks) })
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
    const wordEndGrip = document.createElement('div')

    timeline.className = 'hs-ws-tl'
    playhead.className = 'hs-ws-playhead'

    // «Двигатель»: полоса над словами, которую тянут мышью, и все слова строки едут вместе на одно расстояние.
    const mover = document.createElement('div')

    mover.className = 'hs-ws-mover'
    mover.title = t('Потяни, чтобы сдвинуть все слова строки сразу')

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
            const complete = line.marks.length === line.words.length
            // Слово тянется до своего конца (пауза после него видна как зазор), а не обязательно до начала следующего.
            const end = index + 1 < line.marks.length ? wordEnd(line, index) : complete ? lineEnd(line) : start + OPEN_WORD_SECONDS

            seg.style.left = `${percent(start)}%`
            seg.style.width = `${Math.max(percent(end) - percent(start), 0.4)}%`
            grip.style.left = `${percent(start)}%`
        })

        const complete = line.marks.length === line.words.length

        // Полоса «двигателя» лежит над всеми размеченными словами строки
        mover.hidden = line.marks.length === 0

        if (line.marks.length > 0) {
            const moverEnd = complete ? lineEnd(line) : line.marks[line.marks.length - 1] + OPEN_WORD_SECONDS

            mover.style.left = `${percent(line.marks[0])}%`
            mover.style.width = `${Math.max(percent(moverEnd) - percent(line.marks[0]), 1.5)}%`
        }

        endGrip.hidden = !complete

        if (complete) endGrip.style.left = `${percent(lineEnd(line))}%`

        // Ручка конца выбранного слова (кроме последнего: у него общая красная ручка конца строки).
        const showWordEnd = complete && selected < line.words.length - 1

        wordEndGrip.hidden = !showWordEnd

        if (showWordEnd) wordEndGrip.style.left = `${percent(wordEnd(line, selected))}%`
    }

    // Перетаскивание ручки: время считается по положению мыши на шкале. apply ставит время нужному краю слова.
    const bindDrag = (grip: HTMLElement, index: number, dragPart: 'start' | 'end', apply: (time: number) => void): void => {
        let dragging = false

        grip.addEventListener('pointerdown', (event) => {
            event.preventDefault()
            event.stopPropagation()
            grip.setPointerCapture(event.pointerId)
            dragging = true
            selected = index
            part = dragPart
            remember(line)
        })
        grip.addEventListener('pointermove', (event) => {
            if (!dragging) return

            apply(timeAt(event.clientX, timeline.getBoundingClientRect()))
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

    // Начало слова и конец последнего слова (отметка «конец»): markWord; конец остальных слов: setWordEnd.
    const bindGrip = (grip: HTMLElement, index: number): void => bindDrag(grip, index, 'start', (time) => void markWord(line, index, time))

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
    wordEndGrip.className = 'hs-ws-grip is-wordend'
    wordEndGrip.title = t('Потяни, чтобы сдвинуть конец слова: между словами получится пауза')
    bindDrag(wordEndGrip, selected, 'end', (time) => void setWordEnd(line, selected, time))
    // Перетаскивание «двигателя»: сдвиг считается от состояния в начале жеста, поэтому при возврате мыши слова встают на место.
    {
        let origin: ReturnType<typeof snapshotOf> | null = null
        let pressTime = 0
        let moved = 0

        mover.addEventListener('pointerdown', (event) => {
            event.preventDefault()
            event.stopPropagation()
            mover.setPointerCapture(event.pointerId)
            origin = snapshotOf(line)
            pressTime = timeAt(event.clientX, timeline.getBoundingClientRect())
            moved = 0
            remember(line)
            mover.classList.add('is-dragging')
        })
        mover.addEventListener('pointermove', (event) => {
            if (!origin) return

            restoreSnapshot(line, origin)
            moved = shiftWords(line, timeAt(event.clientX, timeline.getBoundingClientRect()) - pressTime)
            mover.dataset.shift = moved ? `${moved > 0 ? '+' : '−'}${Math.abs(moved).toFixed(2).replace('.', ',')} ${t('с')}` : ''
            layout()
        })
        mover.addEventListener('pointerup', (event) => {
            if (!origin) return

            origin = null
            mover.releasePointerCapture(event.pointerId)
            mover.classList.remove('is-dragging')
            mover.dataset.shift = ''

            if (moved === 0) {
                history.get(line)?.pop()
                layout()

                return
            }

            persistSoon()
            render()
            replayAtSelected(line)
        })
    }

    timeline.append(endGrip, wordEndGrip, mover, ruler, playhead)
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
        const complete = line.marks.length === line.words.length
        const rest = complete ? wordEnd(line, selected) - (selected + 1 < line.words.length ? line.marks[selected + 1] : lineEnd(line)) : 0

        info.textContent =
            selected < line.marks.length
                ? `${line.words[selected]} — ${t('начало')} ${formatTime(line.marks[selected])}${complete ? ` · ${t('конец')} ${formatTime(wordEnd(line, selected))}` : ''}${rest < -0.02 ? ` (${t('пауза {n} с', { n: (-rest).toFixed(2) })})` : ''}${part === 'end' ? ` · ${t('выбран конец слова')}` : ''}`
                : selected === line.marks.length
                  ? t('Следующее слово: {word}. Пробел — когда оно начинает звучать', { word: line.words[selected] })
                  : t('Сначала отметь слова перед этим')
    } else {
        info.textContent = line.marks.length === line.words.length ? `${t('Конец')} — ${formatTime(lineEnd(line))}` : t('Сначала отметь все слова')
    }

    if (line.provisional) info.textContent += ` · ${t('таймкоды черновые: проверь на слух и нажми Enter')}`

    const rows = document.createElement('div')
    const glide = document.createElement('span')
    const listed = listEntries()
    const breakNumbers = new Map(listed.filter((item) => item.kind === 'break').map((item, index) => [item.entry, index + 1]))
    const breakTotal = breakNumbers.size
    const sectionMarks = base?.sections ?? []
    const shownSections = new Set<number>()

    rows.className = 'hs-ws-rows'
    glide.className = 'hs-ws-glide'
    glide.setAttribute('aria-hidden', 'true')
    rows.append(glide, createAddArea(-1))

    // Метки частей показываем перед строкой, к которой они относятся (и перед теми, что в списке не видны).
    const appendSections = (limit: number): void => {
        sectionMarks.forEach((mark, position) => {
            if (shownSections.has(position) || mark.before > limit) return

            shownSections.add(position)
            rows.appendChild(createSectionRow(mark, position))
        })
    }

    for (const entry of listed) {
        const row = document.createElement('button')
        let isSelected = false

        row.type = 'button'
        row.className = 'hs-ws-row'

        if (entry.kind === 'break') {
            const icon = document.createElement('span')
            const caption = document.createElement('span')

            isSelected = breakSel === entry.entry
            row.classList.add('hs-ws-break')
            row.classList.toggle('is-current', isSelected)
            icon.className = 'hs-brk-icon'
            icon.innerHTML = BREAK_ICON
            caption.className = 'hs-brk-label'
            caption.textContent = t('Проигрыш {a} из {b}', { a: breakNumbers.get(entry.entry) ?? 1, b: breakTotal })
            row.append(icon, caption)
            row.addEventListener('click', () => selectBreak(entry.entry, entry.time))
        } else {
            const item = marks[entry.mark]

            if (!item) continue

            appendSections(entry.ordinal)
            isSelected = breakSel === null && entry.mark === current
            row.classList.toggle('is-current', isSelected)
            // Зелёные точки (слова размечены) показываем только на вкладке «Слова»; на «Строках» все точки синие.
            row.classList.toggle('is-marked', tab === 'words' && isMarked(item))
            row.classList.toggle('is-skipped', tab === 'words' && Boolean(item.skipped))

            const number = document.createElement('span')
            const label = document.createElement('span')

            number.className = 'hs-ws-num'
            number.textContent = String(entry.mark + 1)
            label.textContent = item.text
            row.append(number, label)
            row.addEventListener('click', () => goTo(entry.mark))
        }

        rows.appendChild(row)

        // Под выбранной строкой появляется область «Добавить новую строку».
        if (isSelected) rows.appendChild(createAddArea(entry.entry, addElapsed))
    }

    appendSections(Infinity)

    // Вкладки «Строки | Слова» (те же, что «Свой текст | Найденный текст»), справа подсказки по клавишам и меню «…».
    const bar = document.createElement('div')
    const tabs = document.createElement('div')
    const thumb = document.createElement('div')

    bar.className = 'hs-ed-bar'
    tabs.className = 'hokensync-tabs'
    tabs.setAttribute('role', 'tablist')
    tabs.dataset.active = tab
    thumb.className = 'hokensync-tabs-thumb'
    thumb.setAttribute('aria-hidden', 'true')
    tabs.appendChild(thumb)

    const switchFrom = pendingTab

    for (const [id, label] of [['lines', 'Строки'], ['words', 'Слова']] as const) {
        const button = document.createElement('button')
        const text = document.createElement('span')

        button.type = 'button'
        button.className = id === tab ? 'hokensync-tab active' : 'hokensync-tab'
        button.dataset.tab = id
        button.setAttribute('role', 'tab')
        button.setAttribute('aria-selected', String(id === tab))
        button.innerHTML = TAB_ICONS[id]
        text.className = 'hokensync-tab-label'
        text.textContent = t(label)
        button.appendChild(text)

        if (id !== tab) button.addEventListener('click', () => switchTab(id, tabs, thumb))

        tabs.appendChild(button)
    }

    // Новый экран после клика: плашка продолжает движение, начатое на прошлом.
    if (switchFrom && switchFrom.from !== tab) {
        glideThumb(thumb, TAB_ORDER.length, TAB_ORDER.indexOf(switchFrom.from), TAB_ORDER.indexOf(tab), performance.now() - switchFrom.startedAt)
    } else {
        placeThumb(thumb, TAB_ORDER.indexOf(tab), TAB_ORDER.length)
    }

    const moreItems: ChoiceItem[] = [
        { label: t('Сбросить строку'), plain: true, badge: '↺', onPick: resetLine },
        { label: t('Правка списка строк'), plain: true, badge: '≡', onPick: () => requestLeave('list') },
    ]
    const more = createButton('', () => openChoiceMenu(more, moreItems), 'hokensync-more-btn')

    more.title = t('Ещё действия')
    more.setAttribute('aria-label', t('Ещё действия'))
    more.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="5" cy="12" r="1.7"/><circle cx="12" cy="12" r="1.7"/><circle cx="19" cy="12" r="1.7"/></svg>'

    const spacer = document.createElement('span')

    spacer.className = 'hs-ed-spacer'
    const historyBox = document.createElement('div')
    const undo = createButton('', undoWordStamp, 'hs-ed-histbtn')
    const redo = createButton('', redoWordStamp, 'hs-ed-histbtn')

    historyBox.className = 'hs-ed-history'
    undo.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 7 4 12l5 5"/><path d="M4 12h9.5a5.5 5.5 0 0 1 0 11H11"/></svg>'
    redo.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m15 7 5 5-5 5"/><path d="M20 12h-9.5a5.5 5.5 0 0 0 0 11H13"/></svg>'
    undo.title = t('Отменить')
    redo.title = t('Вернуть')
    undo.setAttribute('aria-label', t('Отменить'))
    redo.setAttribute('aria-label', t('Вернуть'))
    undo.disabled = breakSel !== null ? !breakHistory.get(breakSel)?.length : !history.get(line)?.length
    redo.disabled = breakSel !== null ? !breakFuture.get(breakSel)?.length : !future.get(line)?.length
    historyBox.append(undo, redo)

    // «+» в углу: правка текста строки и метки частей. Новая строка добавляется областью в списке слева.
    const plusItems: ChoiceItem[] = [
        { label: t('Изменить текст строки'), plain: true, badge: '✎', onPick: startEditText },
        { label: t('Метка части — над этой строкой'), heading: true, separator: true, onPick: () => {} },
        ...SECTION_LABELS.map((label) => ({ label, onPick: () => addSection(label) })),
    ]
    const plus = createButton('', () => openChoiceMenu(plus, plusItems), 'hokensync-more-btn hs-ed-tipbtn')

    plus.innerHTML = ICONS.plus
    plus.setAttribute('aria-label', t('Правка строки'))
    plus.dataset.hsTipTitle = t('Правка строки')
    plus.dataset.hsTip = t('Изменить текст строки или поставить метку части над ней.')
    plus.disabled = breakSel !== null
    bar.append(tabs, historyBox, spacer, more, createHelp(), plus)

    const controls = document.createElement('div')

    controls.id = 'hokensync-buttons'

    const playButton = createButton('', () => {
        pausePlayWordSync()
        syncPlayIcon(playButton)
    }, 'hs-ed-playbtn')

    syncPlayIcon(playButton)

    const pane = document.createElement('div')
    // Значки с подсказками: сразу под строкой, где написано слово и его таймкоды начала и конца.
    const tools = document.createElement('div')

    pane.className = 'hs-ed-pane'
    tools.className = 'hs-ed-tools'

    if (tab === 'words') {
        const draftHidden = draftStash.has(line)

        tools.append(
            createIconButton(TOOL_ICONS.equal, t('Поровну'), t('Время строки делится между словами поровну.'), equalLine),
            createIconButton(
                draftHidden ? TOOL_ICONS.eyeOff : TOOL_ICONS.eye,
                draftHidden ? t('Показать таймкоды слов') : t('Скрыть таймкоды слов'),
                draftHidden ? t('Таймкоды слов сейчас скрыты. Нажми, чтобы вернуть прежние.') : t('Убирает таймкоды слов этой строки, чтобы разметить её с нуля. Нажми ещё раз, и они вернутся.'),
                toggleDraftWords,
                [],
                draftHidden ? 'is-hidden' : '',
            ),
            createIconButton(TOOL_ICONS.only, t('Только слово'), t('Песня играет только выбранное слово: от его начала до конца. Пока включён повтор (L), слово повторяется.'), toggleWordOnly, ['W'], wordOnly ? 'is-on' : ''),
            createIconButton(TOOL_ICONS.loop, t('Зациклить'), t('Строка проигрывается по кругу. Выключи, чтобы песня шла дальше после строки.'), toggleLoop, ['L'], loop ? 'is-on' : ''),
        )
        pane.append(main, timeline, info, tools)
        controls.append(
            createButton(t('Поставить таймкод'), stampCurrentWord, 'primary'),
            playButton,
            createButton(t('Дальше'), acceptLine, 'primary ml-auto'),
            createButton(t('Назад'), () => requestLeave()),
        )
    } else {
        // Вкладка «Строки» устроена как экран проверки: строка (или проигрыш), её таймкод, ползунок, крупные шаги и кнопки точной подгонки.
        const shown = document.createElement('div')
        const timeLabel = document.createElement('div')
        const coarse = document.createElement('div')
        const onBreak = breakSel !== null && breakTime() !== null

        shown.className = 'hs-ed-linetext'
        timeLabel.className = 'hs-ed-linetime'
        coarse.id = 'hokensync-coarse-row'

        const nudgeText = t('Сдвинуть начало строки или проигрыша.')

        tools.append(
            createIconButton(TOOL_ICONS.backBig, t('Раньше на 0,10 с'), nudgeText, () => nudgeLineStart(-LINE_STEP), ['←']),
            createIconButton(TOOL_ICONS.back, t('Раньше на 0,05 с'), nudgeText, () => nudgeLineStart(-LINE_STEP_FINE), ['Shift', '←']),
            createIconButton(TOOL_ICONS.forward, t('Позже на 0,05 с'), nudgeText, () => nudgeLineStart(LINE_STEP_FINE), ['Shift', '→']),
            createIconButton(TOOL_ICONS.forwardBig, t('Позже на 0,10 с'), nudgeText, () => nudgeLineStart(LINE_STEP), ['→']),
            createIconButton(TOOL_ICONS.loop, t('Зациклить'), t('Строка проигрывается по кругу. Выключи, чтобы песня шла дальше после строки.'), toggleLoop, ['L'], loop ? 'is-on' : ''),
        )

        for (const step of COARSE_STEPS) {
            coarse.appendChild(createButton(`${step > 0 ? '+' : '−'}${Math.abs(step)} ${t('с')}`, () => nudgeLineStart(step)))
        }

        if (onBreak) {
            const entries = base ? parseLrc(base.lrc) : []
            const at = breakSel as number
            const neighbours = [entries.slice(0, at).reverse().find((item) => typeof item.time === 'number')?.time, entries.slice(at + 1).find((item) => typeof item.time === 'number')?.time].filter((time): time is number => typeof time === 'number')

            const caption = document.createElement('span')

            caption.textContent = t('Проигрыш {a} из {b}', { a: breakNumbers.get(breakSel as number) ?? 1, b: Math.max(breakTotal, 1) })
            shown.innerHTML = BREAK_ICON
            shown.appendChild(caption)
            tools.append(createIconButton(ICONS.trash, t('Удалить проигрыш'), t('Подсветка снова продлится до следующей строки.'), removeBreak, [], 'danger'))
            pane.append(shown, timeLabel, tools, createTimeSlider(breakTime() as number, neighbours, timeLabel, setBreakTime, breakTime), coarse)
        } else {
            shown.textContent = line.text
            pane.append(shown, timeLabel, tools, createTimeSlider(line.start, [marks[current - 1], marks[current + 1]].filter((item): item is MarkLine => Boolean(item)).map((item) => item.start), timeLabel, setLineStart, () => marks[current]?.start ?? null), coarse)
        }

        if (!editingText || onBreak) controls.append(playButton)

        if (onBreak) {
            const stamp = createButton(t('Поставить проигрыш'), stampBreak, 'primary')

            stamp.insertAdjacentHTML('afterbegin', BREAK_ICON)
            controls.append(stamp)
        }

        controls.append(createButton(t('Дальше'), nextFromLines, 'primary ml-auto'), createButton(t('Назад'), () => requestLeave()))
    }

    const side = document.createElement('div')
    const body = document.createElement('div')
    const column = document.createElement('div')

    side.className = 'hs-ed-side'
    side.appendChild(rows)
    column.className = swap ? 'hs-ed-main hs-ed-swap' : 'hs-ed-main'
    column.append(top, pane, controls)
    body.className = 'hs-ed-body'
    body.append(side, column)

    // Выезд нового содержимого после переключения вкладки.
    if (switchFrom && switchFrom.from !== tab) {
        body.classList.add(switchFrom.slide)
        pendingTab = null
    }

    content.append(bar, body)

    // Позиция на прошлом кадре: конец строки ловим по переходу через него, а не по «позиция уже за концом» (после перемотки плеер ещё отдаёт старую).
    let previous: number | null = null

    // Каждый кадр: время, курсор на шкале, звучащее слово, кнопка паузы и повтор строки по кругу.
    const tick = (): void => {
        if (uiState.currentMode !== 'word-sync' || !clock.isConnected) return

        const position = getProgressSeconds()

        clock.textContent = formatTime(position ?? 0)
        syncPlayIcon(playButton)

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

            if (breakSel === null && wordOnly && tab === 'words' && selected < line.words.length && line.marks.length > selected) {
                // Только выбранное слово: дошли до его конца — по кругу или стоп.
                const end = wordEnd(line, selected)

                if (!wordEndArmed) {
                    if (position < end - 0.05) wordEndArmed = true
                } else if (isPlaying() && position >= end) {
                    if (loop) replayAtSelected(line)
                    else pause()
                }
            } else if (breakSel === null && isPlaying()) {
                if (loop) {
                    if (position > windowOf(line).to) replay()
                } else {
                    // Повтор выключен: воспроизведение кончается на таймкоде конца строки.
                    const stop = lineEnd(line)

                    if (previous !== null && previous < stop && position >= stop) pause()
                }
            }

            previous = position
        }

        clockFrame = window.requestAnimationFrame(tick)
    }

    clockFrame = window.requestAnimationFrame(tick)

    placeGlide(rows, glide, reentered)
}

export function stopWordSync(): void {
    stopClock()
}
