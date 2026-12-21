import { tLabel } from './i18n'

export interface LyricsLine {
    text: string
    time: number | null
    isBreak?: boolean
}

export function formatTime(seconds: number): string {
    if (!Number.isFinite(seconds)) {
        return '00:00.00'
    }

    const safe = Math.max(0, seconds)
    const minutes = Math.floor(safe / 60)
    const secs = safe - minutes * 60

    return `${String(minutes).padStart(2, '0')}:${secs.toFixed(2).padStart(5, '0')}`
}

// Одна строка может начинаться с несколькими таймкодами («[00:01.00][00:20.00] припев»: один текст в двух местах песни).
const LEADING_STAMPS = /^((?:\[\d{1,3}:\d{2}(?:\.\d+)?\]\s*)+)(.*)$/
const STAMP = /\[(\d{1,3}):(\d{2}(?:\.\d+)?)\]/g

export function parseLrc(lrc: string): LyricsLine[] {
    const result: LyricsLine[] = []
    let expanded = false

    for (const rawLine of lrc.split(/\r?\n/)) {
        const match = rawLine.match(LEADING_STAMPS)

        if (!match) {
            continue
        }

        const rawText = match[2].trim()
        const text = rawText.replace(/\u200B/g, '').trim()
        const stamps = [...match[1].matchAll(STAMP)]

        if (stamps.length > 1) expanded = true

        for (const stamp of stamps) {
            const minutes = Number.parseInt(stamp[1], 10)
            const seconds = Number.parseFloat(stamp[2])

            if (!Number.isFinite(minutes) || !Number.isFinite(seconds)) {
                continue
            }

            result.push({
                text,
                time: minutes * 60 + seconds,
                isBreak: text.length === 0,
            })
        }
    }

    // Строки с несколькими таймкодами разошлись по песне: восстанавливаем порядок по времени (стабильно). Обычный файл не трогаем.
    return expanded ? result.map((line, index) => ({ line, index })).sort((a, b) => (a.line.time ?? 0) - (b.line.time ?? 0) || a.index - b.index).map(({ line }) => line) : result
}

export function lrcToPlainText(lrc: string): string {
    return lrc
        .split(/\r?\n/)
        .map((line) => line.replace(/^\[\d{1,3}:\d{2}(?:\.\d+)?\]\s*/, '').trim())
        .filter(Boolean)
        .join('\n')
}

export function serializeLrc(lines: LyricsLine[]): string {
    return lines
        .filter((line) => line.time !== null)
        .map((line) =>
            line.isBreak || !line.text.trim()
                ? `[${formatTime(line.time!)}] \u200B`
                : `[${formatTime(line.time!)}] ${line.text.trim()}`,
        )
        .join('\n')
}

const SECTION_LABEL =
    /^(?:куплет|припев|предприпев|постприпев|бридж|интерлюдия|интро|аутро|вступление|проигрыш|interlude|verse|chorus|pre-?chorus|post-?chorus|bridge|intro|outro|hook|refrain|instrumental|前奏|主歌|导歌|副歌|后副歌|桥段|过门|尾奏)(?:\s*\d+)?\s*:?$/iu

export function isSectionLabel(line: string): boolean {
    const trimmed = line.trim()

    return /^\[[^\]]*\]$/.test(trimmed) || SECTION_LABEL.test(trimmed)
}

// Метка части (Куплет, Припев...) показывается только в тексте: в LRC её нет.
// before — номер строки текста (без проигрышей), перед которой стоит метка.
export interface SectionMark {
    before: number
    label: string
}

export const SECTION_LABELS = ['Интро', 'Куплет', 'Предприпев', 'Припев', 'Постприпев', 'Бридж', 'Интерлюдия', 'Аутро']

// Старые и английские названия приводятся к единым: Вступление → Интро, Конец → Аутро и т.д.
const LABEL_ALIASES: Array<[RegExp, string]> = [
    [/^(?:вступление|интро|intro|前奏)(?=\s|\d|$)/iu, 'Интро'],
    [/^(?:интерлюдия|interlude|过门)(?=\s|\d|$)/iu, 'Интерлюдия'],
    [/^(?:конец|окончание|концовка|аутро|outro|尾奏)(?=\s|\d|$)/iu, 'Аутро'],
    [/^(?:пред\s*-?\s*припев|pre\s*-?\s*chorus|导歌)(?=\s|\d|$)/iu, 'Предприпев'],
    [/^(?:пост\s*-?\s*припев|post\s*-?\s*chorus|后副歌)(?=\s|\d|$)/iu, 'Постприпев'],
    [/^(?:куплет|verse|主歌)(?=\s|\d|$)/iu, 'Куплет'],
    [/^(?:припев|chorus|副歌)(?=\s|\d|$)/iu, 'Припев'],
    [/^(?:бридж|bridge|桥段)(?=\s|\d|$)/iu, 'Бридж'],
]

function labelOf(line: string): string {
    const trimmed = line.trim()
    const bracket = trimmed.match(/^\[([^\]]*)\]$/)
    const raw = bracket ? bracket[1] : trimmed

    // Всё после двоеточия отбрасывается: «Припев: SEMENYAK» → «Припев».
    const base = raw.split(':')[0].replace(/\s{2,}/g, ' ').trim()

    for (const [pattern, name] of LABEL_ALIASES) {
        const match = base.match(pattern)

        if (match) {
            const rest = base.slice(match[0].length).trim()

            return rest ? `${name} ${rest}` : name
        }
    }

    return base ? base.charAt(0).toUpperCase() + base.slice(1) : ''
}

// Сколько в тексте меток «Куплет» в квадратных скобках (на любом языке): по ним нумеруется следующий куплет.
export function countVerseLabels(text: string): number {
    return text
        .split(/\r?\n/)
        .filter((line) => /^\[/.test(line.trim()) && labelOf(line).startsWith('Куплет')).length
}

function cleanLyricLine(line: string): string {
    return line
        .replace(/\[[^\]]*\]/g, '')
        .replace(/\u200B/g, '')
        .replace(/\s{2,}/g, ' ')
        .trim()
        .replace(/[\s.,\-–—]+$/u, '')
        .trim()
}

// Текст из поля ввода → строки песни и метки. Метки, пустые строки и [скобки] строками песни не становятся.
export function parseLyricsText(text: string): { lines: string[]; sections: SectionMark[] } {
    const lines: string[] = []
    const sections: SectionMark[] = []

    for (const raw of text.split(/\r?\n/)) {
        if (isSectionLabel(raw)) {
            const label = labelOf(raw)

            if (label) sections.push({ before: lines.length, label })

            continue
        }

        const line = cleanLyricLine(raw)

        if (line) lines.push(line)
    }

    return { lines, sections }
}

function pushLabels(out: string[], sections: SectionMark[], index: number): void {
    for (const mark of sections) {
        if (mark.before !== index) continue

        if (out.length && out[out.length - 1] !== '') out.push('')

        out.push(`[${tLabel(mark.label)}]`)
    }
}

export function sectionsToText(lines: string[], sections: SectionMark[]): string {
    const out: string[] = []

    lines.forEach((line, index) => {
        pushLabels(out, sections, index)
        out.push(line)
    })

    pushLabels(out, sections, lines.length)

    return out.join('\n')
}

// Сохранённый LRC → текст для поля: метки на своих местах, проигрыши — пустыми строками.
export function lrcToDisplayText(lrc: string, sections: SectionMark[] = []): string {
    const out: string[] = []
    let ordinal = 0

    for (const raw of lrc.split(/\r?\n/)) {
        if (!raw.trim()) continue

        const body = raw.replace(/^\[\d{1,3}:\d{2}(?:\.\d+)?\]\s*/, '').trim()

        if (!body || body === '\u200B') {
            out.push('')
            continue
        }

        pushLabels(out, sections, ordinal)
        out.push(body)
        ordinal += 1
    }

    pushLabels(out, sections, ordinal)

    return out.join('\n').replace(/\n+$/, '')
}

// Кнопка «Форматирование»: чистит пробелы и знаки в конце строк, метки и пустые строки между частями остаются.
export function formatLyricsText(text: string): string {
    const result: string[] = []

    for (const raw of text.split(/\r?\n/)) {
        const line = raw.replace(/\u200B/g, '').replace(/\s{2,}/g, ' ').trim()

        if (!line) {
            if (result.length && result[result.length - 1] !== '') result.push('')
            continue
        }

        if (isSectionLabel(line)) {
            const label = labelOf(line)

            if (label) {
                if (result.length && result[result.length - 1] !== '') result.push('')

                result.push(`[${tLabel(label)}]`)
            }

            continue
        }

        const cleaned = cleanLyricLine(line)

        if (cleaned) result.push(cleaned)
    }

    while (result.length && result[result.length - 1] === '') result.pop()

    return result.join('\n')
}