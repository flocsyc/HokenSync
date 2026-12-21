// Импорт текста из файла (.lrc или .txt). Чистые функции без DOM — их проверяют тесты.
import { formatTime, type LyricsLine } from './lyrics'

export const MAX_IMPORT_BYTES = 1024 * 1024

export type ImportedLyrics =
    | { kind: 'synced'; lines: LyricsLine[]; lastTime: number }
    | { kind: 'plain'; text: string }

// UTF-8 (с BOM или без), иначе Windows-1251: в ней сохранено много старых русских .lrc.
export function decodeLyricsFile(bytes: Uint8Array): string {
    let text: string

    try {
        text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    } catch {
        text = new TextDecoder('windows-1251').decode(bytes)
    }

    return text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
}

// Таймкод [мм:сс], [мм:сс.xx], [мм:сс,xx] или [мм:сс:xx] → секунды.
const TIME_TAG = /\[(\d{1,3}):(\d{1,2})(?:[.,:](\d{1,3}))?\]/g
const LEADING_TAGS = /^\s*((?:\[\d{1,3}:\d{1,2}(?:[.,:]\d{1,3})?\]\s*)+)(.*)$/
const OFFSET_TAG = /^\s*\[offset:\s*([+-]?\d+)\s*\]\s*$/i
// Служебные теги LRC: [ti:…], [ar:…], [al:…], [by:…], [length:…], [re:…], [ve:…], [au:…], [#:…].
const META_TAG = /^\s*\[(?:[a-z#]{1,10}):[^\]]*\]\s*$/i

function tagToSeconds(minutes: string, seconds: string, fraction: string | undefined): number {
    const frac = fraction ? Number(`0.${fraction.padStart(fraction.length === 1 ? 1 : 2, '0')}`) : 0

    return Number(minutes) * 60 + Number(seconds) + frac
}

// Разбирает файл: если хотя бы у одной строки с текстом есть таймкод — это синхронизированный текст.
export function parseImportedLyrics(text: string): ImportedLyrics {
    const lines: LyricsLine[] = []
    let offsetMs = 0

    for (const raw of text.split('\n')) {
        const offset = raw.match(OFFSET_TAG)

        if (offset) {
            offsetMs = Number(offset[1])
            continue
        }

        const match = raw.match(LEADING_TAGS)

        if (!match) continue

        // Расширенный LRC: таймкоды отдельных слов <мм:сс.xx> убираем, строка остаётся целиком.
        const lyric = match[2].replace(/<\d{1,3}:\d{1,2}(?:[.,:]\d{1,3})?>/g, '').replace(/\u200B/g, '').replace(/\s{2,}/g, ' ').trim()

        // Одна строка может стоять в нескольких местах песни: [00:12.00][01:30.00]Припев.
        for (const tag of match[1].matchAll(TIME_TAG)) {
            lines.push({ text: lyric, time: tagToSeconds(tag[1], tag[2], tag[3]), isBreak: lyric.length === 0 })
        }
    }

    if (lines.some((line) => !line.isBreak)) {
        // [offset:+500] — текст на 0,5 с раньше (так принято в LRC).
        const shift = offsetMs / 1000

        for (const line of lines) line.time = Math.max(0, (line.time ?? 0) - shift)

        lines.sort((a, b) => (a.time ?? 0) - (b.time ?? 0))

        // Проигрыш в начале и подряд идущие проигрыши ничего не дают.
        const cleaned = lines.filter((line, index) => !line.isBreak || (index > 0 && !lines[index - 1].isBreak))

        return { kind: 'synced', lines: cleaned, lastTime: cleaned[cleaned.length - 1]?.time ?? 0 }
    }

    // Обычный текст: служебные теги LRC и пустые таймкоды убираем, остальное как есть.
    const plain = text
        .split('\n')
        .filter((line) => !META_TAG.test(line) && !OFFSET_TAG.test(line))
        .map((line) => line.replace(TIME_TAG, '').trimEnd())
        .join('\n')
        .trim()

    return { kind: 'plain', text: plain }
}

export function describeLastTime(lastTime: number): string {
    return formatTime(lastTime).replace(/\.\d+$/, '')
}
