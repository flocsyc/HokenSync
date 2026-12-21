import { getCachedLyrics } from './lyrics-cache'
import type { SectionMark } from './lyrics'
import type { WordLine } from './lyricsfile'
import { getLyricsSource, markNativeLyrics } from './lyrics-source'
import { hasNativePlainText, readNativeText } from './native-lyrics'
import { getCachedVariants } from './lyrics-find'
import type { CurrentTrack } from './pulsesync'
import { foundOverNative } from './lyrics-preference'
import { getActiveSavedLyrics, isFoundDisabled, isLyricsOff, savedKind } from './storage'
import { dlog } from './log'

// Какой текст показывает страница текста. Порядок: свой сохранённый текст (если он включён) →
// текст Яндекс Музыки с таймкодами → найденный нами с таймкодами (автопоиск в LRCLIB).
// Текст без таймкодов не показываем никогда: для HokenSync это то же, что песня без текста. Страница одна для всех, поэтому родной
// текст показывается в ней же — меню и вид у всех текстов одинаковые.
export interface ViewLyrics {
    trackId: string
    // LRC с таймкодами, а если synced = false — обычный текст.
    lrc: string
    sections: SectionMark[]
    origin: 'saved' | 'found' | 'native'
    synced: boolean
    // Авторы текста, если они указаны в самом тексте меткой [au:…]. У Яндекс Музыки через SDK авторы недоступны.
    writers: string[]
    // У песни есть родной текст с таймкодами: можно переключаться между ним и текстом HokenSync.
    nativeAvailable: boolean
    // Пословная разметка найденного текста (из LRCLIB), если она есть.
    words?: WordLine[]
}

function extractWriters(text: string): string[] {
    const match = text.match(/^\s*\[au:\s*([^\]]+?)\s*\]/im)

    return match ? match[1].split(/\s*[,;/&]\s*/).map((name) => name.trim()).filter(Boolean) : []
}

export async function resolveViewLyrics(track: CurrentTrack): Promise<ViewLyrics | null> {
    const trackId = String(track.id)

    // Для песни выбрано «без текста»: страница текста показывает так, будто его нет.
    if (isLyricsOff(track.artist, track.title)) return null

    const saved = getActiveSavedLyrics(track.title, track.artist)

    if (saved?.lrc.trim()) {
        return {
            trackId,
            lrc: saved.lrc,
            sections: saved.sections ?? [],
            origin: 'saved',
            synced: true,
            writers: extractWriters(saved.lrc),
            nativeAvailable: false,
            words: savedKind(saved) === 'word' ? saved.words : undefined,
        }
    }

    const native = await readNativeText(trackId)
    const nativeSynced = Boolean(native?.synced)

    // Запоминаем, что у песни есть текст Яндекса: по этой отметке меню и автопоиск понимают, что искать не нужно.
    if (nativeSynced) markNativeLyrics(trackId)

    // Найденный текст отключён вручную: будто HokenSync ничего не нашёл.
    const foundDisabled = isFoundDisabled(track.artist, track.title)

    const found = async (): Promise<ViewLyrics | null> => {
        if (foundDisabled) return null

        const cached = await getCachedLyrics(track.title, track.artist).catch(() => null)

        if (!cached?.syncedLyrics?.trim()) return null

        // Текста Яндекса сейчас нет, но недавно он был (сбой связи, например после сворачивания окна) — наш не подставляем, если
        // он не стоял бы выше текста Яндекса и при рабочей связи (выбран вручную или есть пословная разметка). Иначе текст
        // с пословной разметкой пропадал из-за одного неудачного запроса и возвращался только со сменой песни.
        if (!nativeSynced && getLyricsSource(track) === 'native' && !foundOverNative(trackId, cached)) return null

        return {
            trackId,
            lrc: cached.syncedLyrics,
            sections: cached.sections ?? [],
            origin: 'found',
            synced: true,
            writers: extractWriters(cached.syncedLyrics),
            nativeAvailable: nativeSynced,
            words: cached.words,
        }
    }

    // Текст HokenSync впереди текста Яндекса, если его выбрал пользователь или у него есть пословная разметка.
    if (nativeSynced && !foundDisabled) {
        const cachedFound = await getCachedLyrics(track.title, track.artist).catch(() => null)

        if (foundOverNative(trackId, cachedFound)) {
            const preferred = await found()

            if (preferred) return preferred
        }
    }

    if (native?.synced) {
        return {
            trackId,
            lrc: native.text,
            sections: [],
            origin: 'native',
            synced: true,
            writers: extractWriters(native.text),
            nativeAvailable: true,
        }
    }

    const result = await found()

    if (!result) explainMissing(track, { foundDisabled, nativeSynced })

    return result
}

// Один раз на песню пишет в консоль, почему страница текста для неё не открылась (чтобы не гадать, чей текст в окне Яндекса).
const explained = new Set<string>()

function explainMissing(track: CurrentTrack, flags: { foundDisabled: boolean; nativeSynced: boolean }): void {
    const key = `${track.id}|${flags.foundDisabled}|${hasNativePlainText(track.id)}`

    if (explained.has(key)) return

    explained.add(key)

    const yandex = flags.nativeSynced
        ? 'есть, с таймкодами'
        : hasNativePlainText(track.id)
          ? 'есть, но БЕЗ таймкодов (HokenSync такой текст не показывает, поэтому открыто окно Яндекса)'
          : 'нет (или запрос не удался)'
    const variants = getCachedVariants(track)?.length ?? 0
    const recentNative = getLyricsSource(track) === 'native'

    dlog(
        `[HokenSync] Страница текста не открыта: «${track.title}»${track.version ? ` (${track.version})` : ''} — ${track.artist}. Текст Яндекса: ${yandex}. Найденный отключён вручную: ${flags.foundDisabled ? 'да' : 'нет'}. Вариантов LRCLIB в списке: ${variants} (автопоиск подставляет только уверенные). Недавно у песни был текст Яндекса: ${recentNative ? 'да' : 'нет'}.`,
    )
}
