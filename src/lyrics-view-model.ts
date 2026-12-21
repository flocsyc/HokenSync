import { parseLrc, type SectionMark } from './lyrics'
import { wordsKey, type WordLine, type WordTiming } from './lyricsfile'

// Данные для страницы текста: строки с временем начала и проигрыши, на которых загораются точки.
// Здесь нет DOM, поэтому всё проверяется тестами.

export interface LineEntry {
    kind: 'line'
    start: number
    text: string
    // Метки частей («Куплет», «Припев»), которые стоят перед этой строкой.
    labels: string[]
    // В обычном тексте перед этой строкой была пустая строка: рисуем промежуток.
    gapBefore?: boolean
    // Пословная разметка строки (из Lyricsfile LRCLIB), если она есть и совпала с текстом строки.
    words?: WordTiming[]
}

export interface BreakEntry {
    kind: 'break'
    start: number
    end: number
    // Конец песни после последней строки (маркер «конец»): точки не рисуем, но последняя строка здесь гаснет.
    ending?: boolean
}

export type ViewEntry = LineEntry | BreakEntry

// Вступление короче этого не показываем точками: строка и так появится почти сразу.
const MIN_INTRO_SECONDS = 3
// Если конец последнего проигрыша неизвестен, считаем его таким.
const DEFAULT_BREAK_SECONDS = 6

export function buildViewEntries(lrc: string, sections: SectionMark[] = [], duration?: number): ViewEntry[] {
    const parsed = parseLrc(lrc)
        .filter((line) => line.time !== null)
        .sort((a, b) => (a.time as number) - (b.time as number))
    const entries: ViewEntry[] = []
    let ordinal = 0

    for (const line of parsed) {
        const start = line.time as number

        if (line.isBreak) {
            if (entries.length && entries[entries.length - 1].kind === 'break') continue

            entries.push({ kind: 'break', start: entries.length === 0 ? 0 : start, end: start })
            continue
        }

        entries.push({
            kind: 'line',
            start,
            text: line.text,
            labels: sections.filter((mark) => mark.before === ordinal).map((mark) => mark.label),
        })
        ordinal += 1
    }

    // Вступление: до первой строки есть заметная пауза — показываем её точками.
    if (entries.length && entries[0].kind === 'line' && entries[0].start >= MIN_INTRO_SECONDS) {
        entries.unshift({ kind: 'break', start: 0, end: entries[0].start })
    }

    // Конец проигрыша — начало следующей записи; у последнего — конец песни или запасное значение.
    for (let index = 0; index < entries.length; index += 1) {
        const entry = entries[index]

        if (entry.kind !== 'break') continue

        const next = entries[index + 1]
        const end = next ? next.start : (duration ?? entry.start + DEFAULT_BREAK_SECONDS)

        entry.end = end > entry.start ? end : entry.start + DEFAULT_BREAK_SECONDS
    }

    // Конец песни после последней строки (маркер «конец» или проигрыш в самом конце) точками не показываем, но он остаётся
    // записью: после его начала последняя строка перестаёт быть активной и гаснет. Без такого маркера она горит до конца.
    const last = entries[entries.length - 1]

    if (last && last.kind === 'break') last.ending = true

    // Первый проигрыш (из LRC) начинается с нуля: точки идут от начала песни.
    return entries
}

// Текст без таймкодов (родной текст Яндекс Музыки без синхронизации): строки без времени, ни одна не подсвечивается.
export function buildPlainEntries(text: string): ViewEntry[] {
    const entries: ViewEntry[] = []
    let gap = false

    for (const raw of text.replace(/\r/g, '').split('\n')) {
        const line = raw.trim()

        if (!line) {
            gap = entries.length > 0
            continue
        }

        entries.push({ kind: 'line', start: Number.POSITIVE_INFINITY, text: line, labels: [], ...(gap ? { gapBefore: true } : {}) })
        gap = false
    }

    return entries
}

// Номер записи, которая звучит в момент t; -1 — ещё до первой.
export function findActiveIndex(entries: readonly ViewEntry[], t: number): number {
    let result = -1

    for (let index = 0; index < entries.length; index += 1) {
        if (entries[index].start <= t) result = index
        else break
    }

    return result
}

export interface WaitState {
    // Идёт проигрыш или вступление.
    active: boolean
    // Заполнение полосы ожидания, 0…1: она заполняется за первые 90% проигрыша.
    progress: number
    // 0…1: в конце проигрыша полоса опускается и гаснет.
    exit: number
}

// Полоса ожидания заполняется ровно за проигрыш или вступление и уходит в последние 10%,
// так что к началу следующей строки она уже полная и исчезает.
const EXIT_SHARE = 0.1

export function waitState(entry: BreakEntry, t: number): WaitState {
    const length = Math.max(entry.end - entry.start, 0.001)
    const progress = Math.min(Math.max((t - entry.start) / length, 0), 1)

    return {
        active: t >= entry.start && t < entry.end,
        progress: Math.min(progress / (1 - EXIT_SHARE), 1),
        exit: Math.min(Math.max((progress - (1 - EXIT_SHARE)) / EXIT_SHARE, 0), 1),
    }
}

// Для журнала: как слова лежат внутри строк (без текста песни, только числа). По каждой строке с пословной разметкой:
// когда она начинается по LRC, когда начинается следующая запись (строка или проигрыш), сколько слов подключено из слов в тексте
// и для каждого слова «сдвиг от начала строки+длительность» в секундах. «ВНИМАНИЕ» — слова кончаются позже начала следующей записи
// или заметно раньше него (разметка не по этой записи песни или не по этому тексту).
export function describeWordAlignment(entries: readonly ViewEntry[], limit = 12): string[] {
    const rows: string[] = []

    for (let index = 0; index < entries.length && rows.length < limit; index += 1) {
        const entry = entries[index]

        if (entry.kind !== 'line' || !entry.words?.length) continue

        const next = entries[index + 1]
        const nextStart = next && Number.isFinite(next.start) ? next.start : Number.NaN
        const last = entry.words[entry.words.length - 1]
        const tokens = entry.text.split(/\s+/).filter(Boolean).length
        const parts = entry.words
            .slice(0, 14)
            .map((word) => `${(word.start - entry.start).toFixed(2)}+${(word.end - word.start).toFixed(2)}`)
            .join(' ')
        let warning = ''

        if (Number.isFinite(nextStart)) {
            if (last.end > nextStart + 0.05) warning = ` ВНИМАНИЕ: слова кончаются на ${(last.end - nextStart).toFixed(2)} с позже начала следующей записи`
            else if (nextStart - last.end > 4 && next?.kind === 'line') warning = ` ВНИМАНИЕ: слова кончаются на ${(nextStart - last.end).toFixed(2)} с раньше следующей строки`
        }

        rows.push(
            `строка ${index}: старт ${entry.start.toFixed(2)}, следующая запись ${Number.isFinite(nextStart) ? nextStart.toFixed(2) : '—'}${next?.kind === 'break' ? ' (проигрыш)' : ''}; слов ${entry.words.length} (в тексте ${tokens}); слова: ${parts}${entry.words.length > 14 ? ' …' : ''}${warning}`,
        )
    }

    return rows
}

// На сколько секунд строку могли сдвинуть относительно пословной разметки (общий сдвиг времени, правка одной строки).
const MAX_WORD_SHIFT_SECONDS = 15

// Подключает пословную разметку к строкам. Строки сопоставляются по порядку и по тексту (буквы и цифры): так одинаковые
// строки припева попадают на свои повторы, а правки не ломают остальное. Если строку сдвинули по времени (например,
// «сдвинуть всё» в редакторе), слова сдвигаются вместе с ней. Строка с изменённым текстом остаётся без слов и
// подсвечивается целиком, как обычная.
export function attachWords(entries: ViewEntry[], lines: WordLine[] | undefined): void {
    if (!lines?.length) return

    const keys = lines.map((line) => wordsKey(line.text))
    let from = 0

    for (const [position, entry] of entries.entries()) {
        if (entry.kind !== 'line' || !Number.isFinite(entry.start)) continue

        const key = wordsKey(entry.text)

        if (!key) continue

        let found = -1

        for (let index = from; index < lines.length; index++) {
            if (keys[index] === key) {
                found = index
                break
            }
        }

        if (found === -1) continue

        const line = lines[found]!
        const shift = entry.start - line.start

        if (Math.abs(shift) > MAX_WORD_SHIFT_SECONDS) continue

        // Слова не заходят за начало следующей записи: когда строка сменилась, текст предыдущей гаснет, а не дотягивается до её конца.
        const following = entries.slice(position + 1).find((item) => Number.isFinite(item.start))
        const limit = following && following.start > entry.start ? following.start : Number.POSITIVE_INFINITY

        const fitted = line.words.map((word) => ({ text: word.text, start: Math.min(word.start + shift, limit), end: Math.min(word.end + shift, limit) }))
        const unchanged = fitted.every((word, index) => word.start === line.words[index].start && word.end === line.words[index].end)

        entry.words = unchanged ? line.words : fitted
        from = found + 1
    }
}
