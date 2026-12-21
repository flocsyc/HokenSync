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
    // Собственный конец слова (пауза после него), по номеру слова. undefined — слово тянется до начала следующего.
    // У последнего слова конец — endMark.
    pauses?: Array<number | undefined>
    // Строку оставили без пословных таймкодов (в тексте со словами она подсвечивается целиком, как в обычном LRC).
    skipped?: boolean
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
export function buildMarkLines(lrc: string, existing: readonly WordLine[] | undefined, duration?: number, skippedStarts: readonly number[] = []): MarkLine[] {
    const entries = parseLrc(lrc)
    const used = new Set<WordLine>()
    const result: MarkLine[] = []

    entries.forEach((entry, index) => {
        if (entry.isBreak || !entry.text.trim() || typeof entry.time !== 'number' || !Number.isFinite(entry.time)) return

        // Строка без букв и цифр («♪», «— — —», «...») — не слова, а пометка: размечать нечего.
        if (!/[\p{L}\p{N}]/u.test(entry.text)) return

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
            skipped: skippedStarts.some((time) => Math.abs(time - start) < 0.05) || undefined,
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
            line.skipped = undefined

            // Слово кончилось раньше начала следующего: это пауза, конец слова свой.
            const pauses = match.words.map((word, index) => {
                const next = match.words[index + 1]

                return next && word.end + 0.02 < next.start ? word.end + shift : undefined
            })

            if (pauses.some((pause) => pause !== undefined)) line.pauses = pauses

            const lastEnd = match.words[match.words.length - 1].end + shift

            if (Number.isFinite(lastEnd) && lastEnd > line.marks[line.marks.length - 1]) line.endMark = lastEnd

            fitToEnd(line)
        }

        result.push(line)
    })

    return result
}

// Конец последнего слова: отметка «конец» или 0,8 с после начала, но не позже конца строки.
export function lineEnd(line: MarkLine): number {
    const lastStart = line.marks[line.marks.length - 1] ?? line.start

    // Строка не может кончаться позже начала следующей записи: текст гаснет, как только следующая строка (или проигрыш) началась.
    if (line.endMark !== undefined) return Math.min(line.endMark, Math.max(line.end, lastStart + MIN_WORD_GAP))

    return Math.max(lastStart + MIN_WORD_GAP, Math.min(lastStart + DEFAULT_LAST_WORD_SECONDS, Math.max(line.end, lastStart + MIN_WORD_GAP)))
}

const round3 = (value: number): number => Math.round(value * 1000) / 1000

// Конец слова i: своя пауза, если она есть, иначе начало следующего слова (у последнего слова — конец строки).
export function wordEnd(line: MarkLine, index: number): number {
    const own = line.pauses?.[index]

    if (own !== undefined) return own
    if (index + 1 < line.marks.length) return line.marks[index + 1]

    return lineEnd(line)
}

// Паузы должны лежать внутри слова: после его начала и до начала следующего. Остальные снимаются (слово снова тянется до соседа).
function normalizePauses(line: MarkLine): void {
    if (!line.pauses) return

    line.pauses = line.pauses.map((pause, index) => {
        const next = line.marks[index + 1]

        if (pause === undefined || next === undefined || line.marks[index] === undefined) return undefined
        if (pause <= line.marks[index] + MIN_WORD_GAP || pause >= next - 0.005) return undefined

        return pause
    })

    if (line.pauses.every((pause) => pause === undefined)) line.pauses = undefined
}

// Подгоняет слова под конец строки (начало следующей записи): слова и конец не заходят за него. Нужно, когда следующую строку сдвинули
// раньше или в сохранённой разметке слово тянулось дальше начала следующей строки.
export function fitToEnd(line: MarkLine): void {
    const count = line.marks.length

    for (let index = count - 1; index >= 0; index -= 1) {
        const cap = line.end - MIN_WORD_GAP * (count - index)

        if (line.marks[index] > cap) line.marks[index] = round3(Math.max(cap, line.start))
    }

    if (line.endMark !== undefined) line.endMark = round3(Math.min(line.endMark, Math.max(line.end, (line.marks[count - 1] ?? line.start) + MIN_WORD_GAP)))

    normalizePauses(line)
}

// Ставит конец слова index на время time. У последнего слова это отметка «конец»; у остальных конец отдельно от начала следующего:
// между ними получается пауза. Если time не раньше начала следующего слова, пауза снимается. false — поставить нельзя.
export function setWordEnd(line: MarkLine, index: number, time: number): boolean {
    const count = line.words.length

    if (!Number.isFinite(time) || index < 0 || index >= count || line.marks.length < count) return false
    if (index === count - 1) return markWord(line, count, time)

    const next = line.marks[index + 1]
    const pauses = line.pauses ? [...line.pauses] : new Array<number | undefined>(count - 1).fill(undefined)

    pauses[index] = time >= next - 0.005 ? undefined : round3(Math.max(time, line.marks[index] + MIN_WORD_GAP))
    line.pauses = pauses
    line.provisional = false
    normalizePauses(line)

    return true
}

// Ставит начало слова index на время time (index равен числу слов — конец последнего слова). Слово можно ставить, только если
// все слова перед ним уже отмечены: отметки идут по порядку. Время зажимается между соседними словами, поэтому слова не меняются
// местами и не получают нулевую длину. Любая отметка подтверждает строку. false — поставить нельзя.
export function markWord(line: MarkLine, index: number, time: number): boolean {
    const count = line.words.length

    if (!Number.isFinite(time) || index < 0 || index > count) return false

    // Конец последнего слова.
    if (index === count) {
        if (line.marks.length < count) return false

        const last = line.marks[count - 1] + MIN_WORD_GAP

        line.endMark = round3(Math.min(Math.max(time, last), Math.max(line.end, last)))
        line.provisional = false

        return true
    }

    // Нельзя пропустить слово: сначала все, что перед ним.
    if (index > line.marks.length) return false

    const lower = Math.max(0, (index > 0 ? line.marks[index - 1] : Number.NEGATIVE_INFINITY) + MIN_WORD_GAP)
    const nextMark = index + 1 < line.marks.length ? line.marks[index + 1] : undefined
    // Слово не может начаться позже начала следующей строки: остальным словам строки должно хватить места до неё.
    const cap = Math.max(line.end - MIN_WORD_GAP * (count - index), lower)
    const upper = Math.min(nextMark !== undefined ? nextMark - MIN_WORD_GAP : Number.POSITIVE_INFINITY, cap)
    const value = round3(Math.min(Math.max(time, lower), upper))

    if (index === line.marks.length) line.marks.push(value)
    else line.marks[index] = value

    normalizePauses(line)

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

// Сдвигает все слова строки (начала, паузы и конец последнего) на одно и то же число секунд. Сдвиг зажимается: первое слово не уходит
// раньше нуля, а последнее и конец не заходят за конец строки. Возвращает фактический сдвиг (0 — сдвигать некуда).
export function shiftWords(line: MarkLine, delta: number): number {
    if (!Number.isFinite(delta) || line.marks.length === 0) return 0

    const first = line.marks[0]
    const last = line.marks[line.marks.length - 1]
    const room = Math.min(line.end - MIN_WORD_GAP - last, line.endMark !== undefined ? Math.max(line.end, last + MIN_WORD_GAP) - line.endMark : Number.POSITIVE_INFINITY)
    const applied = round3(Math.min(Math.max(delta, -first), Math.max(room, 0)))

    if (Math.abs(applied) < 1e-9) return 0

    line.marks = line.marks.map((mark) => round3(mark + applied))

    if (line.endMark !== undefined) line.endMark = round3(line.endMark + applied)
    if (line.pauses) line.pauses = line.pauses.map((pause) => (pause === undefined ? undefined : round3(pause + applied)))

    line.provisional = false

    return applied
}

export function clearMarks(line: MarkLine): void {
    line.marks = []
    line.endMark = undefined
    line.pauses = undefined
    line.provisional = false
    line.skipped = undefined
}

// Время строки (от её начала до начала следующей записи) делится на слова поровну: у строки из 3 слов длиной 9 секунд каждому по 3.
// false — у строки нет времени.
export function splitEqually(line: MarkLine): boolean {
    const span = line.end - line.start

    if (!(span > MIN_WORD_GAP * line.words.length)) return false

    line.marks = line.words.map((_word, index) => round3(line.start + (span * index) / line.words.length))
    line.endMark = round3(line.end)
    line.pauses = undefined
    line.provisional = false
    line.skipped = undefined

    return true
}

// Оставить строку без пословных таймкодов: она подсвечивается целиком, как в обычном LRC.
export function skipLine(line: MarkLine): void {
    clearMarks(line)
    line.skipped = true
}

// Со строкой закончили: слова отмечены или строку сознательно оставили без слов.
export function isDone(line: MarkLine): boolean {
    return Boolean(line.skipped) || isMarked(line)
}

// Черновая раскладка слов по строке. Ничего не знает о звуке: время строки делится между словами по слогам (гласным; короткие служебные слова легче), после слова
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

// Короткие служебные слова (союзы, предлоги, частицы, местоимения): в песне их часто «проглатывают», поэтому в черновой раскладке
// им достаётся меньше времени, чем полноценному слогу. Только слова в один слог.
const LIGHT_WORDS = new Set([
    'и', 'а', 'но', 'да', 'же', 'ли', 'бы', 'б', 'ж', 'не', 'ни', 'в', 'во', 'на', 'с', 'со', 'к', 'ко', 'у', 'о', 'об', 'от', 'до', 'за', 'из', 'по', 'под', 'при', 'про', 'для', 'без', 'над',
    'я', 'ты', 'он', 'мы', 'вы', 'мне', 'меня', 'тебя', 'что', 'как', 'так', 'то', 'вот', 'уж', 'им', 'их',
    'a', 'an', 'the', 'and', 'or', 'but', 'to', 'of', 'in', 'on', 'at', 'by', 'for', 'as', 'so', 'if', 'is', 'am', 'are', 'was', 'be', 'i', "i'm", "i'll", "i'd", 'you', 'he', 'she', 'it', 'we', 'my', 'me', 'your', 'his', 'her', 'its', 'our', 'us', 'them', 'that', 'this', 'with', 'from', 'up', 'out', 'no', 'not', 'do', 'did', 'can', "'cause", "'til",
])
const LIGHT_WORD_WEIGHT = 0.5

// Слово без знаков по краям, в нижнем регистре, «ё» как «е».
function plainWord(word: string): string {
    return word
        .toLowerCase()
        .replace(/ё/gu, 'е')
        .replace(/^[^\p{L}']+|[^\p{L}']+$/gu, '')
}

// «Вес» слова: слоги (служебное слово в один слог считается легче) плюс пауза после знака препинания (в слогах).
function wordWeight(word: string): number {
    const pause = /[.!?…]["»)]*$|[—–]|\s-(\s|$)/u.test(word) ? 0.8 : /[,;:]["»)]*$/u.test(word) ? 0.4 : 0
    const syllables = countSyllables(word)
    const light = syllables === 1 && LIGHT_WORDS.has(plainWord(word)) ? LIGHT_WORD_WEIGHT : syllables

    return light + pause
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
    line.pauses = undefined
    line.skipped = undefined
    line.provisional = true
}

// Снимок отметок строки для отмены последней правки.
export interface MarkSnapshot {
    // Начало строки: его тоже можно сдвинуть в редакторе, поэтому отмена возвращает и его.
    start?: number
    marks: number[]
    endMark?: number
    pauses?: Array<number | undefined>
    provisional?: boolean
    skipped?: boolean
}

export function snapshotOf(line: MarkLine): MarkSnapshot {
    return { start: line.start, marks: [...line.marks], endMark: line.endMark, pauses: line.pauses ? [...line.pauses] : undefined, provisional: line.provisional, skipped: line.skipped }
}

export function restoreSnapshot(line: MarkLine, snapshot: MarkSnapshot): void {
    if (snapshot.start !== undefined) line.start = snapshot.start

    line.marks = [...snapshot.marks]
    line.endMark = snapshot.endMark
    line.pauses = snapshot.pauses ? [...snapshot.pauses] : undefined
    line.provisional = snapshot.provisional
    line.skipped = snapshot.skipped
}

// Сдвигает начало строки на новое время: слова, паузы и конец едут вместе с ней. Возвращает сдвиг в секундах (0 — ничего не изменилось).
export function moveLineStart(line: MarkLine, start: number): number {
    const delta = start - line.start

    if (!Number.isFinite(delta) || Math.abs(delta) < 1e-9) return 0

    line.start = start
    line.marks = line.marks.map((time) => time + delta)
    if (line.endMark !== undefined) line.endMark += delta
    if (line.pauses) line.pauses = line.pauses.map((time) => (time === undefined ? undefined : time + delta))

    return delta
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

// Сколько строк пропущено без слов.
export function countSkipped(lines: readonly MarkLine[]): number {
    return lines.filter((line) => line.skipped).length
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
    line.pauses = donor.pauses ? donor.pauses.map((pause) => (pause === undefined ? undefined : round3(line.start + (pause - donor.start) * scale))) : undefined
    line.skipped = undefined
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
                end: index < line.words.length - 1 ? (line.pauses?.[index] ?? line.marks[index + 1]) : lastEnd,
            })),
        })
    }

    return result
}
