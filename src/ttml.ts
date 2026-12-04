// Разбор TTML — формата, в котором Apple Music хранит тексты (с пословной разметкой и без неё). Чистые функции без DOM:
// их проверяют тесты. Читается только нужная часть формата: абзацы <p begin end> и слова-обёртки <span begin end> внутри них.
// Фоновые голоса (ttm:role="x-bg"), переводы и транскрипции (x-translation, x-roman) пропускаются: в нашем тексте они лишние.
import type { LyricsLine } from './lyrics'
import type { WordLine, WordTiming } from './lyricsfile'

export interface TtmlLine {
    text: string
    start: number
    end: number
    // Пусто, если у файла разметка только по строкам.
    words: WordTiming[]
}

// Время в TTML: «16.360», «1:02.5», «0:01:02.500», «16.36s», «1500ms».
export function parseTtmlTime(value: string | undefined | null): number | null {
    if (!value) return null

    const text = value.trim()
    let match: RegExpExecArray | null

    if ((match = /^(\d+(?:\.\d+)?)ms$/.exec(text))) return Number(match[1]) / 1000
    if ((match = /^(\d+(?:\.\d+)?)s$/.exec(text))) return Number(match[1])
    if ((match = /^(\d+(?:\.\d+)?)m$/.exec(text))) return Number(match[1]) * 60
    if (/^\d+(?:\.\d+)?$/.test(text)) return Number(text)

    const parts = text.split(':')

    if (parts.length < 2 || parts.length > 3) return null

    const numbers = parts.map(Number)

    if (numbers.some((number) => !Number.isFinite(number))) return null

    return numbers.reduce((total, number) => total * 60 + number, 0)
}

function attribute(attributes: string, name: string): string | undefined {
    const match = new RegExp(`(?:^|\\s)(?:[\\w-]+:)?${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`).exec(attributes)

    return match ? (match[1] ?? match[2]) : undefined
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }

function decode(text: string): string {
    return text.replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (whole, code: string) => {
        if (code[0] === '#') {
            const point = code[1] === 'x' || code[1] === 'X' ? Number.parseInt(code.slice(2), 16) : Number.parseInt(code.slice(1), 10)

            return Number.isFinite(point) ? String.fromCodePoint(point) : whole
        }

        return ENTITIES[code.toLowerCase()] ?? whole
    })
}

const SKIPPED_ROLES = /x-bg|x-translation|x-roman/i

interface OpenSpan {
    id: number
    skip: boolean
    begin: number | null
    end: number | null
}

function parseParagraph(attributes: string, inner: string): TtmlLine | null {
    const paragraphBegin = parseTtmlTime(attribute(attributes, 'begin'))
    const paragraphEnd = parseTtmlTime(attribute(attributes, 'end'))
    const words: Array<{ text: string; start: number; end: number | null; span: number }> = []
    const stack: OpenSpan[] = []
    let plain = ''
    let nextId = 0

    for (const token of inner.matchAll(/<(\/?)span\b([^>]*?)(\/?)>|<br\s*\/?>|([^<]+)/gi)) {
        if (token[4] === undefined && token[0].toLowerCase().startsWith('<br')) {
            plain += ' '
            continue
        }

        if (token[4] === undefined) {
            if (token[1]) {
                stack.pop()
            } else if (!token[3]) {
                const role = attribute(token[2] ?? '', 'role') ?? ''

                stack.push({
                    id: nextId++,
                    skip: SKIPPED_ROLES.test(role) || (stack[stack.length - 1]?.skip ?? false),
                    begin: parseTtmlTime(attribute(token[2] ?? '', 'begin')),
                    end: parseTtmlTime(attribute(token[2] ?? '', 'end')),
                })
            }

            continue
        }

        if (stack.some((span) => span.skip)) continue

        const text = decode(token[4])
        const timed = [...stack].reverse().find((span) => span.begin !== null)

        if (timed) {
            const last = words[words.length - 1]

            if (last && last.span === timed.id) last.text += text
            else words.push({ text, start: timed.begin!, end: timed.end, span: timed.id })
        } else if (!text.trim() && words.length) {
            // Пробел между словами-обёртками: у слова он остаётся на конце.
            words[words.length - 1]!.text += ' '
        } else {
            plain += text
        }
    }

    const timedWords = words.filter((word) => word.text.trim().length > 0)
    const lineText = (timedWords.length ? timedWords.map((word) => word.text).join('') : plain).replace(/\s+/g, ' ').trim()

    if (!lineText) return null

    const start = paragraphBegin ?? timedWords[0]?.start

    if (start === undefined || start === null) return null

    const lastWord = timedWords[timedWords.length - 1]
    const end = paragraphEnd ?? lastWord?.end ?? (lastWord ? lastWord.start + 1 : start + 1)

    return {
        text: lineText,
        start,
        end: Math.max(end, start),
        words: timedWords.map((word, index) => ({
            text: word.text,
            start: word.start,
            end: Math.max(word.end ?? timedWords[index + 1]?.start ?? end, word.start),
        })),
    }
}

// Строки текста по порядку времени. Пусто, если в файле нет ни одного абзаца с текстом и временем.
export function parseTtml(xml: string): TtmlLine[] {
    const lines: TtmlLine[] = []

    for (const paragraph of xml.matchAll(/<p\b([^>]*)>([\s\S]*?)<\/p>/gi)) {
        const line = parseParagraph(paragraph[1] ?? '', paragraph[2] ?? '')

        if (line) lines.push(line)
    }

    return lines.sort((a, b) => a.start - b.start)
}

// Пауза между строками не короче этой превращается в проигрыш (как в тексте с таймкодами из LRCLIB).
const BREAK_GAP_SECONDS = 6

export function ttmlToLyrics(lines: TtmlLine[]): { lines: LyricsLine[]; words: WordLine[] } {
    const result: LyricsLine[] = []
    const words: WordLine[] = []

    lines.forEach((line, index) => {
        result.push({ text: line.text, time: line.start, isBreak: false })

        if (line.words.length) words.push({ text: line.text, start: line.start, end: line.end, words: line.words })

        const next = lines[index + 1]

        if (next && next.start - line.end >= BREAK_GAP_SECONDS) result.push({ text: '', time: line.end, isBreak: true })
    })

    return { lines: result, words }
}
