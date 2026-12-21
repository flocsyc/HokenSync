// Публикация слов: сборка файла Lyricsfile (YAML) для поля lyricsfile в POST /api/publish LRCLIB и проверка таймкодов перед отправкой.
// Формат (lrclib.net/lyricsfile, версия 1.0):
//
//   version: "1.0"
//   metadata: { title, artist, album, duration_ms }
//   lines: - text, start_ms, end_ms, words: - text, start_ms, end_ms
//   plain: обычный текст
//
// Если lyricsfile есть в запросе, LRCLIB считает его главным и сам выводит из него syncedLyrics и plainLyrics; мы всё равно отправляем и их
// (для старых программ и на случай, если сервер сменит правило). Слова берутся только у строк, где совпали и время, и текст, и только
// если их времена идут по порядку: иначе строка уходит без слов, а не с мусором (опубликованное потом не удалить).
import { t } from './i18n'
import { wordsKey, type WordLine } from './lyricsfile'

// Насколько может отличаться начало строки в LRC и в разметке слов (в LRC время округлено до сотых). Как в lyricsfile.ts.
const LINE_TOLERANCE_SECONDS = 0.6

interface SyncedLine {
    // Секунды от начала песни.
    start: number
    text: string
}

const SYNCED_LINE = /^\[(\d{1,3}):(\d{2}(?:\.\d+)?)\]\s*(.*)$/

export function parseSyncedLines(synced: string): SyncedLine[] {
    const lines: SyncedLine[] = []

    for (const raw of synced.split(/\r?\n/)) {
        const match = SYNCED_LINE.exec(raw)

        if (!match) continue

        lines.push({ start: Number(match[1]) * 60 + Number(match[2]), text: match[3].replace(/\u200B/g, '').trim() })
    }

    return lines
}

const ms = (seconds: number): number => Math.max(0, Math.round(seconds * 1000))

// Строка YAML в двойных кавычках: правила экранирования JSON подходят YAML 1.2.
const quote = (value: string): string => JSON.stringify(value)

export interface LyricsfileInput {
    title: string
    artist: string
    album: string
    // Секунды.
    duration: number
    // Синхронизированный текст в том виде, в каком он уходит в syncedLyrics (toSyncedLyrics).
    synced: string
    plain: string
    words: readonly WordLine[]
}

export interface LyricsfileResult {
    yaml: string
    // Сколько строк с текстом получили слова, и сколько строк с текстом всего.
    wordLines: number
    textLines: number
}

// null — слов не получилось подключить ни к одной строке: тогда публикуется обычный LRC.
export function buildLyricsfile(input: LyricsfileInput): LyricsfileResult | null {
    const synced = parseSyncedLines(input.synced)
    const durationMs = ms(input.duration)
    const out: string[] = [
        'version: "1.0"',
        '',
        'metadata:',
        `  title: ${quote(input.title)}`,
        `  artist: ${quote(input.artist)}`,
        `  album: ${quote(input.album)}`,
        `  duration_ms: ${durationMs}`,
        '',
        'lines:',
    ]
    let wordLines = 0
    let textLines = 0

    synced.forEach((line, index) => {
        const startMs = ms(line.start)
        const next = synced[index + 1]
        let endMs = next ? ms(next.start) : durationMs
        let words: WordLine['words'] = []

        if (line.text) {
            textLines += 1

            const key = wordsKey(line.text)
            let best: WordLine | null = null
            let bestDistance = LINE_TOLERANCE_SECONDS

            for (const candidate of input.words) {
                const distance = Math.abs(candidate.start - line.start)

                if (distance <= bestDistance && wordsKey(candidate.text) === key) {
                    best = candidate
                    bestDistance = distance
                }
            }

            if (best && wordsAreOrdered(best.words)) {
                words = best.words
                wordLines += 1
            }
        }

        if (words.length) {
            // Строка кончается там, где кончилось последнее слово (но не позже следующей строки), чтобы не растягивать её на паузу.
            const lastEnd = ms(words[words.length - 1].end)

            endMs = next ? Math.min(Math.max(lastEnd, startMs), Math.max(ms(next.start), startMs)) : Math.max(lastEnd, startMs)
        }

        endMs = Math.min(Math.max(endMs, startMs), Math.max(durationMs, startMs))

        // Отступы как в настоящих файлах LRCLIB/LRCGET: список под lines: без отступа, поля через два пробела. Так же пишут то, что
        // потом читают самодельные разборщики (в том числе наш lyricsfile.ts).
        out.push(`- text: ${quote(line.text)}`, `  start_ms: ${startMs}`, `  end_ms: ${endMs}`)

        if (words.length) {
            out.push('  words:')

            for (const word of words) {
                const wordStart = Math.max(ms(word.start), startMs)

                out.push(`  - text: ${quote(word.text)}`, `    start_ms: ${wordStart}`, `    end_ms: ${Math.max(ms(word.end), wordStart)}`)
            }
        }
    })

    if (!wordLines) return null

    out.push('', `plain: ${quote(input.plain)}`, '')

    return { yaml: out.join('\n'), wordLines, textLines }
}

// Слова годятся для публикации, если у каждого есть текст и времена не идут назад.
function wordsAreOrdered(words: WordLine['words']): boolean {
    if (!words.length) return false

    let previous = -Infinity

    for (const word of words) {
        if (!word.text.trim() || !Number.isFinite(word.start) || !Number.isFinite(word.end)) return false
        if (word.start + 0.001 < previous || word.end + 0.001 < word.start) return false

        previous = word.start
    }

    return true
}

// ---------- Проверка таймкодов перед публикацией ----------

export interface TimingReport {
    // Ошибки: с ними публиковать нельзя (метки идут не по порядку или уходят за конец песни).
    errors: string[]
    // Предупреждения: публиковать можно, но стоит посмотреть.
    warnings: string[]
}

const clock = (seconds: number): string => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`

// Строки приходят в виде syncedLyrics.
export function checkPublishTiming(synced: string, duration: number): { unordered: number; beyondEnd: number; tooClose: number; longGap: number; sameTime: number } {
    const lines = parseSyncedLines(synced)
    let unordered = 0
    let tooClose = 0
    let longGap = 0
    let sameTime = 0

    for (let index = 1; index < lines.length; index += 1) {
        const previous = lines[index - 1]
        const line = lines[index]
        const gap = line.start - previous.start

        if (gap < -0.001) unordered += 1
        else if (gap < 0.001 && previous.text && line.text) sameTime += 1
        else if (gap < 0.3 && previous.text && line.text) tooClose += 1
        else if (gap > 60 && previous.text && line.text) longGap += 1
    }

    // Метка позже конца песни (с запасом 2 секунды на разницу в длительности).
    const beyondEnd = lines.filter((line) => line.start > duration + 2).length

    return { unordered, beyondEnd, tooClose, longGap, sameTime }
}

export function describeTiming(synced: string, duration: number): TimingReport {
    const result = checkPublishTiming(synced, duration)
    const report: TimingReport = { errors: [], warnings: [] }

    if (result.unordered) report.errors.push(t('Таймкоды идут не по порядку ({n}). Поправь их в редакторе.', { n: result.unordered }))

    if (result.beyondEnd) {
        report.errors.push(t('Меток позже конца песни ({duration}): {n}. Поправь их в редакторе.', { duration: clock(duration), n: result.beyondEnd }))
    }

    if (result.sameTime) report.warnings.push(t('Строк с одинаковым временем: {n}.', { n: result.sameTime }))
    if (result.tooClose) report.warnings.push(t('Строк, которые идут почти подряд (меньше 0,3 с): {n}.', { n: result.tooClose }))
    if (result.longGap) report.warnings.push(t('Пауз между строками дольше минуты без метки проигрыша: {n}.', { n: result.longGap }))

    return report
}
