// Пословная разметка из формата Lyricsfile (YAML), который LRCLIB отдаёт в поле lyricsfile. Нужна только часть формата:
//
//   lines:
//   - text: Тихо лужи покрывает лёд
//     start_ms: 16360
//     end_ms: 20123
//     words:
//     - text: 'Тихо '
//       start_ms: 16360
//     - text: 'лужи '
//       start_ms: 16885
//
// Целый YAML-разборщик здесь не нужен: читаем только блок lines и в нём text, start_ms, end_ms и words.
// У слова конец в формате не хранится — им считается начало следующего слова, а у последнего — конец строки.

export interface WordTiming {
    text: string
    // Секунды от начала песни.
    start: number
    end: number
}

export interface WordLine {
    text: string
    start: number
    end: number
    words: WordTiming[]
}

// Слово не может длиться дольше этого, если конца у строки нет.
const FALLBACK_WORD_SECONDS = 0.8

function scalar(raw: string): string {
    const value = raw.trim()

    if (value.length >= 2 && value.startsWith("'") && value.endsWith("'")) return value.slice(1, -1).replace(/''/g, "'")

    if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
        try {
            return JSON.parse(value) as string
        } catch {
            return value.slice(1, -1)
        }
    }

    return value
}

interface DraftWord {
    text: string
    start: number
    end: number
}

interface DraftLine {
    text: string
    start: number
    end: number
    words: DraftWord[]
}

export function parseLyricsfileWords(yaml: string): WordLine[] {
    const drafts: DraftLine[] = []
    let inLines = false
    let inWords = false
    let line: DraftLine | null = null
    let word: DraftWord | null = null

    for (const raw of yaml.split(/\r?\n/)) {
        if (/^lines:\s*$/.test(raw)) {
            inLines = true
            continue
        }

        if (!inLines) continue

        // Следующий ключ верхнего уровня (например, plain:) — строки закончились.
        if (/^\S/.test(raw) && !raw.startsWith('- ')) break

        let match: RegExpExecArray | null

        if ((match = /^- text:\s?(.*)$/.exec(raw))) {
            line = { text: scalar(match[1]), start: Number.NaN, end: Number.NaN, words: [] }
            drafts.push(line)
            inWords = false
            word = null
            continue
        }

        if (!line) continue

        if (/^ {2}words:\s*$/.test(raw)) {
            inWords = true
            continue
        }

        if (inWords) {
            if ((match = /^ {2}- text:\s?(.*)$/.exec(raw))) {
                word = { text: scalar(match[1]), start: Number.NaN, end: Number.NaN }
                line.words.push(word)
                continue
            }

            if (word && (match = /^ {4}start_ms:\s*(\d+)/.exec(raw))) {
                word.start = Number(match[1]) / 1000
                continue
            }

            if (word && (match = /^ {4}end_ms:\s*(\d+)/.exec(raw))) {
                word.end = Number(match[1]) / 1000
                continue
            }
        }

        if ((match = /^ {2}start_ms:\s*(\d+)/.exec(raw))) line.start = Number(match[1]) / 1000
        else if ((match = /^ {2}end_ms:\s*(\d+)/.exec(raw))) line.end = Number(match[1]) / 1000
    }

    const result: WordLine[] = []

    for (const draft of drafts) {
        const timed = draft.words.filter((item) => Number.isFinite(item.start) && item.text.trim())

        if (!Number.isFinite(draft.start) || !timed.length) continue

        const lineEnd = Number.isFinite(draft.end) ? draft.end : timed[timed.length - 1].start + FALLBACK_WORD_SECONDS

        result.push({
            text: draft.text,
            start: draft.start,
            end: lineEnd,
            words: timed.map((item, index) => ({
                text: item.text,
                start: item.start,
                end: Number.isFinite(item.end) ? item.end : Math.max(item.start + 0.05, index + 1 < timed.length ? timed[index + 1].start : lineEnd),
            })),
        })
    }

    return result
}

// Слова сравниваем только по буквам и цифрам: пробелы, знаки и регистр в разметке и в тексте могут различаться.
export function wordsKey(text: string): string {
    return text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')
}

function clock(seconds: number): string {
    const total = Math.max(0, Math.round(seconds * 100))
    const minutes = Math.floor(total / 6000)
    const rest = total - minutes * 6000

    return `${String(minutes).padStart(2, '0')}:${String(Math.floor(rest / 100)).padStart(2, '0')}.${String(rest % 100).padStart(2, '0')}`
}

// Насколько может отличаться начало строки в LRC и в пословной разметке (в LRC время округлено до сотых).
const LINE_TOLERANCE_SECONDS = 0.6

// Какая доля строк с текстом в LRC получает слова из разметки (тем же правилом: время в пределах LINE_TOLERANCE_SECONDS и тот
// же текст по буквам). 0 — слов нет, 1 — слова у каждой строки. У некоторых записей слова размечены только у первых строк:
// подсветка в такой записи то по словам, то по строкам, и полная запись предпочтительнее.
export function wordCoverage(synced: string, lines: readonly WordLine[] | undefined): number {
    if (!lines?.length) return 0

    let total = 0
    let covered = 0

    for (const raw of synced.split(/\r?\n/)) {
        const match = /^\[(\d{1,3}):(\d{2}(?:\.\d+)?)\]\s*(.*)$/.exec(raw)

        if (!match || !match[3].replace(/\u200B/g, '').trim()) continue

        total += 1

        const start = Number(match[1]) * 60 + Number(match[2])
        const key = wordsKey(match[3])

        if (lines.some((line) => Math.abs(line.start - start) <= LINE_TOLERANCE_SECONDS && wordsKey(line.text) === key)) covered += 1
    }

    return total ? covered / total : 0
}

// Запись считается полностью размеченной по словам, когда слова есть почти у всех строк.
export const FULL_WORDS_COVERAGE = 0.9

// LRC с метками на каждом слове (Enhanced LRC): «[00:16.36] <00:16.36>Тихо <00:16.88>лужи …<00:20.12>». Строки берутся из
// обычного LRC (там есть проигрыши и пустые строки), слова добавляются к тем строкам, где совпали и время, и текст.
export function toEnhancedLrc(synced: string, lines: WordLine[]): string {
    return synced
        .split(/\r?\n/)
        .map((raw) => {
            const match = /^\[(\d{1,3}):(\d{2}(?:\.\d+)?)\]\s*(.*)$/.exec(raw)

            if (!match) return raw

            const start = Number(match[1]) * 60 + Number(match[2])
            const text = match[3]

            if (!text.trim()) return raw

            const key = wordsKey(text)
            let best: WordLine | null = null
            let bestDistance = LINE_TOLERANCE_SECONDS

            for (const line of lines) {
                const distance = Math.abs(line.start - start)

                if (distance <= bestDistance && wordsKey(line.text) === key) {
                    best = line
                    bestDistance = distance
                }
            }

            if (!best) return raw

            // Пауза внутри строки: слово кончилось раньше начала следующего, тогда после слова ставится отдельная метка конца
            // («<00:16.88>лужи<00:17.20> <00:17.40>покрывает»). Читатели без поддержки этого видят обычный пробел.
            const lastIndex = best.words.length - 1
            const words = best.words
                .map((word, index) => {
                    const next = best.words[index + 1]
                    const pause = index < lastIndex && next && word.end + 0.02 < next.start

                    if (!pause) return `<${clock(word.start)}>${word.text}`

                    const spaces = /\s*$/.exec(word.text)?.[0] ?? ''

                    return `<${clock(word.start)}>${word.text.slice(0, word.text.length - spaces.length)}<${clock(word.end)}>${spaces}`
                })
                .join('')

            return `[${match[1].padStart(2, '0')}:${match[2]}] ${words.trimEnd()}<${clock(best.end)}>`
        })
        .join('\n')
}
