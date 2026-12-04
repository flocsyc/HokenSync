import { t } from './i18n'
import { getCachedLyrics } from './lyrics-cache'
import type { CurrentTrack } from './pulsesync'
import { isFoundDisabled, isFoundLyricsPreferred, isNativeLyricsChosen, setFoundLyricsPreferred, setNativeLyricsChosen } from './storage'
import { showToast } from './ui/toast'
import { ensureAutoSearch } from './yandex/lyrics-model'

let switching = false

// Текст HokenSync стоит выше текста Яндекса: пользователь выбрал его сам, либо у найденного текста есть пословная разметка
// (она лучше подсвечивается) и пользователь не выбирал текст Яндекса вручную.
export function foundOverNative(trackId: string | number, cached: { words?: unknown[] } | null | undefined): boolean {
    if (isFoundLyricsPreferred(trackId)) return true

    return Boolean(cached?.words?.length) && !isNativeLyricsChosen(trackId)
}

// Переключение между текстом Яндекс Музыки и текстом HokenSync для песни. Выбор запоминается.
// Если текста HokenSync ещё нет — ищем его; не нашли — остаёмся на тексте Яндекса. true — переключились.
export async function switchLyricsSource(track: CurrentTrack, toHoken: boolean): Promise<boolean> {
    if (!toHoken) {
        // Выбор запоминаем: иначе текст с пословной разметкой снова встал бы выше текста Яндекса.
        setNativeLyricsChosen(track.id, true)
        setFoundLyricsPreferred(track.id, false)
        return true
    }

    setNativeLyricsChosen(track.id, false)

    if (switching) return false

    switching = true

    const hasFound = async (): Promise<boolean> =>
        !isFoundDisabled(track.artist, track.title) &&
        Boolean((await getCachedLyrics(track.title, track.artist).catch(() => null))?.syncedLyrics?.trim())

    try {
        // Сначала отмечаем выбор: без этого автопоиск не ищет текст для песен с текстом Яндекса.
        setFoundLyricsPreferred(track.id, true)

        if (await hasFound()) return true

        await ensureAutoSearch(track).catch(() => undefined)

        if (await hasFound()) {
            setFoundLyricsPreferred(track.id, true)
            return true
        }

        setFoundLyricsPreferred(track.id, false)
        showToast('HokenSync не нашёл текст', 'warning', t('Для этой песни нет подходящего текста с таймкодами. Остаётся текст Яндекс Музыки.'))

        return false
    } finally {
        switching = false
    }
}
