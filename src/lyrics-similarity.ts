// Проверка, что два текста — одна и та же песня. Нужна поиску: чтобы не подставлять чужой текст только потому, что название
// совпало, сверяем сами строки. Одна песня (оригинал, кавер, перевыпуск) даёт заметную долю одинаковых строк, а две разные
// песни с одним названием почти не пересекаются.

// Короткие строки («oh», «yeah») есть в любой песне и ничего не доказывают.
const MIN_LINE_LENGTH = 8
// Доля строк меньшего текста, найденная в другом, и минимум совпавших строк.
export const SAME_LYRICS_MIN_OVERLAP = 0.4
export const SAME_LYRICS_MIN_SHARED = 3

function lineKey(line: string): string {
    return line
        .replace(/\[\d{1,3}:\d{2}(?:\.\d+)?\]|<\d{1,3}:\d{2}(?:\.\d+)?>/g, '')
        .toLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, '')
}

export function lyricLineSet(text: string): Set<string> {
    const lines = new Set<string>()

    for (const line of text.split(/\r?\n/)) {
        const key = lineKey(line)

        if (key.length >= MIN_LINE_LENGTH) lines.add(key)
    }

    return lines
}

// Доля строк меньшего из двух текстов, которые есть и в другом (0…1), и число совпавших строк.
export function lyricsOverlap(a: string, b: string): { share: number; shared: number } {
    const first = lyricLineSet(a)
    const second = lyricLineSet(b)
    const smaller = first.size <= second.size ? first : second
    const larger = smaller === first ? second : first

    if (!smaller.size) return { share: 0, shared: 0 }

    let shared = 0

    for (const line of smaller) if (larger.has(line)) shared += 1

    return { share: shared / smaller.size, shared }
}

export function isSameLyrics(a: string, b: string): boolean {
    const { share, shared } = lyricsOverlap(a, b)

    return shared >= SAME_LYRICS_MIN_SHARED && share >= SAME_LYRICS_MIN_OVERLAP
}
