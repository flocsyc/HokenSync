// Расширенный LRC (Enhanced LRC): «[00:16.36] <00:16.36>Слово <00:16.88>слово<00:17.40>». Метки <мм:сс.хх> стоят перед каждым словом,
// последняя без слова обозначает конец строки. Здесь разбор такого файла: обычный LRC без слов и пословная разметка отдельно.
import type { WordLine, WordTiming } from './lyricsfile'

const LINE = /^\[(\d{1,3}):(\d{2}(?:\.\d+)?)\]\s*(.*)$/
const TAG = /<(\d{1,3}):(\d{2}(?:\.\d+)?)>/g
// Конец последнего слова, если файл его не указал: не дольше этого и не позже начала следующей строки.
const FALLBACK_WORD_SECONDS = 1.5

export interface EnhancedLrcResult {
    // Обычный LRC: строки с таймкодами без меток слов.
    lrc: string
    words: WordLine[]
}

// null — меток слов в файле нет, это обычный LRC.
export function parseEnhancedLrc(content: string): EnhancedLrcResult | null {
    interface Draft {
        stamp: string
        start: number
        rest: string
    }

    const drafts: Draft[] = []

    for (const raw of content.split(/\r?\n/)) {
        const match = LINE.exec(raw)

        if (match) drafts.push({ stamp: `[${match[1].padStart(2, '0')}:${match[2]}]`, start: Number(match[1]) * 60 + Number(match[2]), rest: match[3] })
    }

    if (!drafts.some((draft) => new RegExp(TAG.source).test(draft.rest))) return null

    const lrc: string[] = []
    const words: WordLine[] = []

    drafts.forEach((draft, index) => {
        const text = draft.rest.replace(new RegExp(TAG.source, 'g'), '').replace(/\s+/g, ' ').trim()

        lrc.push(`${draft.stamp} ${text}`.trimEnd())

        const tags = [...draft.rest.matchAll(new RegExp(TAG.source, 'g'))]

        if (!text || !tags.length) return

        const parts: Array<{ time: number; text: string }> = tags.map((tag, tagIndex) => ({
            time: Number(tag[1]) * 60 + Number(tag[2]),
            text: draft.rest.slice((tag.index ?? 0) + tag[0].length, tags[tagIndex + 1]?.index ?? draft.rest.length),
        }))
        const spoken = parts.filter((part) => part.text.trim())

        if (!spoken.length) return

        const tail = parts[parts.length - 1]
        const nextStart = drafts.slice(index + 1).find((item) => item.start > draft.start)?.start
        const lastStart = spoken[spoken.length - 1].time
        // Завершающая метка без слова — конец строки; иначе конец не указан.
        const lineEnd = !tail.text.trim() && tail.time > lastStart ? tail.time : Math.min(nextStart ?? lastStart + FALLBACK_WORD_SECONDS, lastStart + FALLBACK_WORD_SECONDS)
        const timed: WordTiming[] = spoken.map((part, partIndex) => {
            const nextStart = partIndex + 1 < spoken.length ? spoken[partIndex + 1].time : undefined
            // Метка без слова сразу после слова — его конец (пауза до следующего слова).
            const following = parts[parts.indexOf(part) + 1]
            const explicitEnd = following && !following.text.trim() && following.time > part.time ? following.time : undefined

            if (nextStart === undefined) return { text: part.text, start: part.time, end: Math.max(lineEnd, part.time + 0.01) }

            return { text: part.text, start: part.time, end: Math.max(Math.min(explicitEnd ?? nextStart, nextStart), part.time + 0.01) }
        })

        words.push({ text, start: draft.start, end: timed[timed.length - 1].end, words: timed })
    })

    return { lrc: lrc.join('\n'), words }
}
