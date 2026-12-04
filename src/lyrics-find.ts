import { makeTrackKey } from './keys'
import { markLyricsUncertain } from './lyrics-cache'
import { lrcToPlainText } from './lyrics'
import { parseLyricsfileWords, type WordLine } from './lyricsfile'
import { searchLyricsAll, type LyricsVariant } from './lyrics-search'


// ---------------------------------------------------------------------------
// Варианты текста из LRCLIB: хранятся в памяти, чтобы закрытие меню не запускало поиск заново
// ---------------------------------------------------------------------------

export interface FoundVariant {
    plain: string
    synced: string
    trackName: string
    artistName: string
    duration?: number
    breaks: number
    score: number
    // Можно подставлять без вопросов (название, артист и длительность совпадают, есть таймкоды).
    confident: boolean
    // Пословная разметка (если у записи в LRCLIB она есть).
    words?: WordLine[]
}

const VARIANTS_TTL_MS = 60 * 60 * 1000
const EMPTY_TTL_MS = 10 * 60 * 1000
const VARIANTS_LIMIT = 100

const variantsCache = new Map<string, { at: number; ttl: number; items: FoundVariant[] }>()
const variantsInFlight = new Map<string, Promise<FoundVariant[]>>()

function variantsKey(track: { title: string; artist: string }): string {
    return makeTrackKey(track.title, track.artist)
}

// Слова разбираем только у записей, где они действительно есть: у остальных в lyricsfile лежат одни строки.
function wordsOf(lyricsfile: string | null | undefined): WordLine[] | undefined {
    if (!lyricsfile || !lyricsfile.includes('words:')) return undefined

    const words = parseLyricsfileWords(lyricsfile)

    return words.length ? words : undefined
}

function toFoundVariant(variant: LyricsVariant): FoundVariant {
    const candidate = variant.candidate
    const synced = candidate.syncedLyrics?.trim() ?? ''

    return {
        plain: candidate.plainLyrics?.trim() || (synced ? lrcToPlainText(synced) : ''),
        synced,
        trackName: candidate.trackName?.trim() ?? '',
        artistName: candidate.artistName?.trim() ?? '',
        duration: typeof candidate.duration === 'number' ? candidate.duration : undefined,
        breaks: variant.breaks,
        score: variant.score,
        confident: variant.confident,
        words: wordsOf(candidate.lyricsfile),
    }
}

// Только то, что уже найдено (без сети): null — для этой песни ещё не искали или срок хранения вышел.
export function getCachedVariants(track: { title: string; artist: string; version?: string }): FoundVariant[] | null {
    const key = variantsKey(track)
    const entry = variantsCache.get(key)

    if (!entry) return null

    if (Date.now() - entry.at > entry.ttl) {
        variantsCache.delete(key)
        return null
    }

    return entry.items
}

// Варианты текста для трека: сначала с таймкодами, среди равных выше те, где отмечены проигрыши.
// Повторный вызов в течение часа сети не трогает. Одновременные вызовы делят один поиск.
export async function findLyricsVariants(
    track: { title: string; baseTitle?: string; artist: string; duration?: number; version?: string },
    force = false,
    stopAtConfident = false,
): Promise<FoundVariant[]> {
    const key = variantsKey(track)

    if (!force) {
        const cached = getCachedVariants(track)

        if (cached) return cached

        const running = variantsInFlight.get(key)

        if (running) return running
    }

    const request = searchLyricsAll(track, stopAtConfident)
        .then((variants) => {
            const items = variants.map(toFoundVariant)
            // Поиск остановился на первом уверенном совпадении: список неполный, в общий кэш его не кладём
            // (найденный текст автопоиск и так сохраняет сам).
            const partial = stopAtConfident && items.some((item) => item.confident)

            if (!partial) {
                variantsCache.set(key, {
                    at: Date.now(),
                    ttl: items.length ? VARIANTS_TTL_MS : EMPTY_TTL_MS,
                    items,
                })
            }

            // Варианты есть, но уверенного среди них нет: запоминаем на диск, чтобы не искать заново при каждом запуске.
            if (items.length && !items.some((item) => item.confident)) {
                void markLyricsUncertain(track.title, track.artist).catch(() => {})
            }

            while (variantsCache.size > VARIANTS_LIMIT) {
                const oldest = variantsCache.keys().next().value

                if (oldest === undefined) break

                variantsCache.delete(oldest)
            }

            return items
        })
        .finally(() => {
            variantsInFlight.delete(key)
        })

    variantsInFlight.set(key, request)

    return request
}
