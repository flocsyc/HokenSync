// Строит слова строки: каждое слово в своём элементе, между словами обычный пробел (поэтому перенос строки работает как у
// обычного текста). Слова без пробела на конце (части одного слова) склеиваются без пробела.
import type { WordTiming } from '../../lyricsfile'
import { LINE_DIM, type LyricWord, type LyricWordLine } from './types'

// Слова, которые звучат не короче этого времени, подсвечиваются по буквам: каждая буква заливается, поднимается и
// увеличивается в свою долю времени слова (получается волна по слову).
export const LETTER_SPLIT_MS = 800

export interface LetterTiming {
    char: string
    start: number
    end: number
}

// Делит слово на буквы с равными долями времени. Время в миллисекундах. null — слово короткое или из одной буквы.
export function letterTimings(text: string, startMs: number, endMs: number): LetterTiming[] | null {
    const chars = Array.from(text)
    const duration = endMs - startMs

    if (chars.length < 2 || duration < LETTER_SPLIT_MS) return null

    return chars.map((char, index) => ({
        char,
        start: startMs + (duration * index) / chars.length,
        end: startMs + (duration * (index + 1)) / chars.length,
    }))
}

export function buildWordLine(lineEl: HTMLElement, textEl: HTMLElement, words: WordTiming[]): LyricWordLine | null {
    const renderable = words.filter((word) => word.text.trim().length > 0)

    if (!renderable.length) return null

    textEl.textContent = ''

    const items: LyricWord[] = []

    renderable.forEach((word, index) => {
        const trimmed = word.text.trim()
        const letters = letterTimings(trimmed, word.start * 1000, word.end * 1000)

        if (letters) {
            // Долгое слово: группа без собственной подсветки, внутри каждая буква в своём элементе.
            const group = document.createElement('span')

            group.className = 'hs-wd-group'
            textEl.appendChild(group)

            for (const letter of letters) {
                const span = document.createElement('span')

                span.className = 'hs-wd'
                span.textContent = letter.char
                group.appendChild(span)
                items.push({ el: span, start: letter.start, end: letter.end, lift: 0, glow: 0 })
            }
        } else {
            const span = document.createElement('span')

            span.className = 'hs-wd'
            span.textContent = trimmed
            textEl.appendChild(span)
            items.push({ el: span, start: word.start * 1000, end: word.end * 1000, lift: 0, glow: 0 })
        }

        if (index < renderable.length - 1 && /\s$/.test(word.text)) textEl.appendChild(document.createTextNode(' '))
    })

    return {
        lineEl,
        start: Math.min(...items.map((item) => item.start)),
        end: Math.max(...items.map((item) => item.end)),
        words: items,
        settling: false,
        opacity: LINE_DIM,
    }
}
