// Общие ключи и нормализация названий. Ключи сохранённых текстов, кэша и вариантов
// должны строиться одинаково во всех модулях, поэтому функции живут только здесь.

// Только буквы и цифры в нижнем регистре: «AC/DC» и «ac dc» дают один ключ.
export function normalizeKeyPart(value: unknown): string {
    return String(value ?? '')
        .trim()
        .toLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, '')
}

// Ключ песни: «исполнитель|название».
export function makeTrackKey(title: unknown, artist: unknown): string {
    return `${normalizeKeyPart(artist)}|${normalizeKeyPart(title)}`
}

export const TITLE_NOISE = [
    'cover',
    'remix',
    'legacy',
    'live',
    'acoustic',
    'radio edit',
    'radioedit',
    'extended',
    'version',
    'edit',
    'paused',
]

// Название без пометок версии: скобок («Song (Live)») и хвоста после тире, где есть служебное слово («Song - Radio Edit»,
// «Song - Live at X»). Служебные слова внутри самого названия не трогаем: «Live Forever», «Cover Me», «Edit the Sadness»
// остаются целыми. Если после чистки ничего не осталось, возвращаем название как есть.
export function normalizeTitle(value: unknown): string {
    const original = String(value ?? '')
    let result = original.toLowerCase().replace(/[\[(].*?[\])]/g, ' ')
    const parts = result.split(/\s[-–—]\s/)

    if (parts.length > 1) {
        const tail = parts.slice(1).join(' ')
        const noisy = TITLE_NOISE.some((noise) => new RegExp(`(?:^|[^\\p{L}\\p{N}])${noise}(?:$|[^\\p{L}\\p{N}])`, 'u').test(tail))

        if (noisy) result = parts[0]
    }

    return normalizeKeyPart(result) || normalizeKeyPart(original)
}

// Разделители нескольких исполнителей: «A, B», «A & B», «A feat. B», «A x B».
const ARTIST_SEPARATOR = /\s*(?:,|;|\/|&|\+|×|\bfeat\.?|\bft\.?|\bfeaturing\b|\bwith\b|\band\b|\bx\b|\sх\s|\sи\s)\s*/iu

export function splitArtists(value: unknown): string[] {
    return String(value ?? '')
        .split(ARTIST_SEPARATOR)
        .map(normalizeKeyPart)
        .filter(Boolean)
}

function words(value: unknown): string[] {
    return String(value ?? '')
        .toLowerCase()
        .split(/[^\p{L}\p{N}]+/u)
        .filter(Boolean)
}

function containsSequence(haystack: string[], needle: string[]): boolean {
    if (!needle.length || needle.length > haystack.length) return false

    for (let start = 0; start + needle.length <= haystack.length; start += 1) {
        if (needle.every((word, index) => haystack[start + index] === word)) return true
    }

    return false
}

// Исполнители совпадают: целиком, есть общий участник («A» и «A, B» / «A feat. B»)
// или одно имя целыми словами входит в другое («Макс Корж» и «Макс Корж х Тима»).
// Вхождение части слова не считается: «Muse» и «Museum», «Queen» и «Queens of the Stone Age» — разные.
export function artistsOverlap(requested: unknown, candidate: unknown): boolean {
    const a = normalizeKeyPart(requested)
    const b = normalizeKeyPart(candidate)

    if (!a || !b) return false
    if (a === b) return true

    const right = new Set(splitArtists(candidate))

    if (splitArtists(requested).some((part) => right.has(part))) return true

    const left = words(requested)
    const other = words(candidate)

    return left.length <= other.length ? containsSequence(other, left) : containsSequence(left, other)
}
