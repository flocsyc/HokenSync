// Разметка слов своего текста: строка играет по кругу, пользователь отмечает начало каждого слова нажатием или двигает границы
// на шкале. Здесь только чистая логика (проверяется тестами): строки для разметки, отметки слов, перенос времени с повторяющихся
// строк, сборка пословной разметки.
import { parseLrc } from './lyrics'
import { wordsKey, type WordLine } from './lyricsfile'

export interface MarkLine {
    // Текст строки и её время из LRC.
    text: string
    start: number
    // Где строка кончается: начало следующей записи (строки или проигрыша), у последней — длительность песни.
    end: number
    // Слова строки (знаки без букв приклеены к соседнему слову, см. splitWords).
    words: string[]
    // Время начала каждого слова по порядку. Меньше слов, пока строка размечена не до конца.
    marks: number[]
    // Конец последнего слова, если его отметили.
    endMark?: number
    // Время перенесено с такой же строки и ещё не проверено: в разметку и счёт не попадает, пока строку не подтвердят или не поправят.
    provisional?: boolean
}

// Две отметки подряд не могут стоять ближе: иначе слово получило бы нулевую длину.
export const MIN_WORD_GAP = 0.02
// Конец последнего слова без отметки: не дольше этого и не позже конца строки.
const DEFAULT_LAST_WORD_SECONDS = 0.8
const LAST_LINE_SECONDS = 6
// Насколько может отличаться время строки в LRC и в уже сохранённой разметке.
const MATCH_SECONDS = 15
// Перенесённая с повтора разметка не должна выходить за конец строки больше чем на столько секунд (иначе её сжимаем).
const COPY_OVERFLOW_SECONDS = 1

// Слова строки по пробелам. Знаки без букв и цифр («—», «-», «...», «&») словом не считаются: это пауза или знак препинания, а не звук,
// ему нечего отмечать. Такой знак приклеивается к слову перед ним («Ты —»), а в начале строки к слову после него («— Привет»).
export function splitWords(text: string): string[] {
    const tokens = text.trim().split(/\s+/).filter(Boolean)
    const words: string[] = []
    let carry = ''

    for (const token of tokens) {
        if (/[\p{L}\p{N}]/u.test(token)) {
            words.push(carry ? `${carry} ${token}` : token)
            carry = ''
        } else if (words.length) {
            words[words.length - 1] = `${words[words.length - 1]} ${token}`
        } else {
            carry = carry ? `${carry} ${token}` : token
        }
    }

    // В строке нет ни одной буквы (например, только «…»): оставляем как есть, чтобы строка не потеряла слова.
    if (!words.length && carry) words.push(carry)

    return words
}

// Строки текста с таймкодами из LRC; если слова уже размечены (из TTML, расширенного LRC или прошлой разметки), отметки берутся оттуда.
export function buildMarkLines(lrc: string, existing: readonly WordLine[] | undefined, duration?: number): MarkLine[] {
    const entries = parseLrc(lrc)
    const used = new Set<WordLine>()
    const result: MarkLine[] = []

    entries.forEach((entry, index) => {
        if (entry.isBreak || !entry.text.trim() || typeof entry.time !== 'number' || !Number.isFinite(entry.time)) return

        const words = splitWords(entry.text)
        const start = entry.time
        const next = entries.slice(index + 1).find((item) => typeof item.time === 'number' && Number.isFinite(item.time))
        const fallback = duration && duration > start ? duration : start + LAST_LINE_SECONDS
        const line: MarkLine = {
            text: entry.text.trim(),
            start,
            end: Math.max(typeof next?.time === 'number' ? next.time : fallback, start + MIN_WORD_GAP),
            words,
            marks: [],
        }

        // Старая разметка той же строки: тот же текст по буквам, то же число слов (иначе слова поправили и разметка не подходит).
        const key = wordsKey(line.text)
        const match = (existing ?? [])
            .filter((candidate) => !used.has(candidate) && candidate.words.length === words.length && wordsKey(candidate.text) === key && Math.abs(candidate.start - start) <= MATCH_SECONDS)
            .sort((a, b) => Math.abs(a.start - start) - Math.abs(b.start - start))[0]

        if (match) {
            used.add(match)

            const shift = start - match.start

            line.marks = match.words.map((word) => word.start + shift)

            const lastEnd = match.words[match.words.length - 1].end + shift

            if (Number.isFinite(lastEnd) && lastEnd > line.marks[line.marks.length - 1]) line.endMark = lastEnd
        }

        result.push(line)
    })

    return result
}

// Конец последнего слова: отметка «конец» или 0,8 с после начала, но не позже конца строки.
export function lineEnd(line: MarkLine): number {
    if (line.endMark !== undefined) return line.endMark

    const lastStart = line.marks[line.marks.length - 1] ?? line.start

    return Math.max(lastStart + MIN_WORD_GAP, Math.min(lastStart + DEFAULT_LAST_WORD_SECONDS, Math.max(line.end, lastStart + MIN_WORD_GAP)))
}

const round3 = (value: number): number => Math.round(value * 1000) / 1000

// Ставит начало слова index на время time (index равен числу слов — конец последнего слова). Слово можно ставить, только если
// все слова перед ним уже отмечены: отметки идут по порядку. Время зажимается между соседними словами, поэтому слова не меняются
// местами и не получают нулевую длину. Любая отметка подтверждает строку. false — поставить нельзя.
export function markWord(line: MarkLine, index: number, time: number): boolean {
    const count = line.words.length

    if (!Number.isFinite(time) || index < 0 || index > count) return false

    // Конец последнего слова.
    if (index === count) {
        if (line.marks.length < count) return false

        line.endMark = round3(Math.max(time, line.marks[count - 1] + MIN_WORD_GAP))
        line.provisional = false

        return true
    }

    // Нельзя пропустить слово: сначала все, что перед ним.
    if (index > line.marks.length) return false

    const lower = Math.max(0, (index > 0 ? line.marks[index - 1] : Number.NEGATIVE_INFINITY) + MIN_WORD_GAP)
    const nextMark = index + 1 < line.marks.length ? line.marks[index + 1] : undefined
    const upper = nextMark !== undefined ? nextMark - MIN_WORD_GAP : Number.POSITIVE_INFINITY
    const value = round3(Math.min(Math.max(time, lower), upper))

    if (index === line.marks.length) line.marks.push(value)
    else line.marks[index] = value

    // Последнее слово уехало за прежний конец: конец возвращаем к значению по умолчанию.
    if (index === count - 1 && line.endMark !== undefined && value > line.endMark - MIN_WORD_GAP) line.endMark = undefined

    line.provisional = false

    return true
}

// Сдвиг отметки слова index (index равен числу слов — конец последнего слова) на delta секунд. false — сдвигать некуда.
export function nudgeMark(line: MarkLine, index: number, delta: number): boolean {
    const count = line.words.length
    const current = index < line.marks.length ? line.marks[index] : index === count && line.marks.length === count ? lineEnd(line) : undefined

    if (current === undefined) return false

    const before = index < count ? line.marks[index] : lineEnd(line)

    markWord(line, index, current + delta)

    const after = index < count ? line.marks[index] : lineEnd(line)

    return Math.abs(after - before) > 1e-9
}

export function clearMarks(line: MarkLine): void {
    line.marks = []
    line.endMark = undefined
    line.provisional = false
}

// Черновая раскладка слов по строке. Ничего не знает о звуке: время строки делится между словами по слогам (гласным), после слова
// со знаком препинания (запятая, точка, тире) добавляется пауза. Это только заготовка для правки на слух, поэтому раскладка
// помечается как непроверенная (provisional).
const MAX_SECONDS_PER_SYLLABLE = 0.6
const MIN_SECONDS_PER_SYLLABLE = 0.15
const LINE_TAIL_SECONDS = 0.2

// Слогов в слове: гласные (кириллица и латиница); у слова без гласных считаем один.
export function countSyllables(word: string): number {
    const vowels = word.toLowerCase().match(/[аеёиоуыэюяaeiouyàâäéèêëîïôöûüùáíóú]/gu)

    return Math.max(1, vowels?.length ?? 0)
}

// «Вес» слова: слоги плюс пауза после знака препинания (в слогах).
function wordWeight(word: string): number {
    const pause = /[.!?…]["»)]*$|[—–]|\s-(\s|$)/u.test(word) ? 0.8 : /[,;:]["»)]*$/u.test(word) ? 0.4 : 0

    return countSyllables(word) + pause
}

export function layoutWords(line: MarkLine): void {
    const weights = line.words.map(wordWeight)
    const total = weights.reduce((sum, weight) => sum + weight, 0)
    const room = Math.max(line.end - line.start - LINE_TAIL_SECONDS, total * MIN_SECONDS_PER_SYLLABLE)
    const span = Math.min(room, total * MAX_SECONDS_PER_SYLLABLE)
    let at = line.start

    line.marks = weights.map((weight) => {
        const mark = round3(at)

        at += (span * weight) / total

        return mark
    })
    line.endMark = round3(line.start + span)
    line.provisional = true
}

// Снимок отметок строки для отмены последней правки.
export interface MarkSnapshot {
    marks: number[]
    endMark?: number
    provisional?: boolean
}

export function snapshotOf(line: MarkLine): MarkSnapshot {
    return { marks: [...line.marks], endMark: line.endMark, provisional: line.provisional }
}

export function restoreSnapshot(line: MarkLine, snapshot: MarkSnapshot): void {
    line.marks = [...snapshot.marks]
    line.endMark = snapshot.endMark
    line.provisional = snapshot.provisional
}

export function confirmLine(line: MarkLine): void {
    line.provisional = false
}

// Слова отмечены у всех слов строки и строка подтверждена.
export function isMarked(line: MarkLine): boolean {
    return line.words.length > 0 && line.marks.length === line.words.length && !line.provisional
}

export function countMarked(lines: readonly MarkLine[]): number {
    return lines.filter(isMarked).length
}

// Перенос времени с такой же строки, которая уже размечена (припевы и повторы поются почти одинаково). Берётся ближайшая по порядку
// такая строка с тем же текстом и числом слов; отсчёт идёт от начала строки. Если разметка выходит за конец строки больше чем
// на секунду, она сжимается. Время помечается как непроверенное. false — подходящей строки нет.
export function copyFromRepeat(line: MarkLine, all: readonly MarkLine[]): boolean {
    const key = wordsKey(line.text)
    const position = all.indexOf(line)
    const donor = all
        .map((item, index) => ({ item, distance: Math.abs(index - position) }))
        .filter(({ item }) => item !== line && isMarked(item) && item.words.length === line.words.length && wordsKey(item.text) === key)
        .sort((a, b) => a.distance - b.distance)[0]?.item

    if (!donor) return false

    const offsets = donor.marks.map((mark) => mark - donor.start)
    const endOffset = lineEnd(donor) - donor.start
    const room = Math.max(line.end - line.start + COPY_OVERFLOW_SECONDS, MIN_WORD_GAP * line.words.length)
    const scale = endOffset > room ? room / endOffset : 1

    line.marks = offsets.map((offset) => round3(line.start + offset * scale))
    line.endMark = round3(line.start + endOffset * scale)
    line.provisional = true

    return true
}

// Пословная разметка для сохранения: только строки, размеченные до конца и подтверждённые. Слово кончается там, где начинается
// следующее; у последнего конец — отметка «конец» или 0,8 с после начала, но не позже конца строки.
export function toWordLines(lines: readonly MarkLine[]): WordLine[] {
    const result: WordLine[] = []

    for (const line of lines) {
        if (!isMarked(line)) continue

        const lastEnd = lineEnd(line)

        result.push({
            text: line.text,
            start: line.start,
            end: lastEnd,
            words: line.words.map((word, index) => ({
                text: index < line.words.length - 1 ? `${word} ` : word,
                start: line.marks[index],
                end: index < line.words.length - 1 ? line.marks[index + 1] : lastEnd,
            })),
        })
    }

    return result
}
