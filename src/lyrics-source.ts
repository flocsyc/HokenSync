import { readNativeText } from './native-lyrics'
import type { CurrentTrack } from './pulsesync'

export type LyricsSource = 'none' | 'native' | 'lrclib'

const OBSERVED_TTL_MS = 60 * 60 * 1000
const nativeTracks = new Map<string, number>()

function isRecent(timestamp: number): boolean {
    return Date.now() - timestamp <= OBSERVED_TTL_MS
}

export function markNativeLyrics(trackId: string | number): void {
    nativeTracks.set(String(trackId), Date.now())
}

// Есть ли у песни настоящий синхронизированный текст Яндекс Музыки. Перехватчик запросов страницы в режиме SDK
// недоступен, поэтому спрашиваем у PulseSync напрямую (общий кэш, см. native-lyrics.ts).
export async function refreshNativeLyrics(track: CurrentTrack): Promise<void> {
    const id = String(track.id)
    const native = await readNativeText(id)

    if (native?.synced) markNativeLyrics(id)
}

function hasRecentNativeLyrics(track: CurrentTrack): boolean {
    const timestamp = nativeTracks.get(String(track.id))

    if (!timestamp) return false

    if (!isRecent(timestamp)) {
        nativeTracks.delete(String(track.id))
        return false
    }

    return true
}

// Тексты LRCLIB, которые подставлял сам PulseSync, раньше замечал перехватчик запросов страницы.
// В режиме SDK его нет, поэтому здесь остаётся только родной текст Яндекс Музыки.
export function getLyricsSource(track: CurrentTrack): LyricsSource {
    return hasRecentNativeLyrics(track) ? 'native' : 'none'
}
