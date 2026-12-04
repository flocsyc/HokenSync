import { fetchYandexLyrics } from './pulsesync'
import { dlog } from './log'

// Текст самой Яндекс Музыки для песни: общий для страницы текста и меню, чтобы не спрашивать Яндекс по нескольку раз
// и не повторять запрос, если он уже ответил «текста нет» (404).
export interface NativeText {
    synced: boolean
    text: string
}

const FOUND_TTL_MS = 5 * 60 * 1000
// «Текста нет» — окончательный ответ Яндекса, помним его долго; сбой связи — коротко, чтобы скоро спросить снова.
const MISSING_TTL_MS = 30 * 60 * 1000
const FAILED_TTL_MS = 30 * 1000
const SYNCED_LINE = /^\[\d+:\d+(?:\.\d+)?\]\s*\S+/m

const cache = new Map<string, { at: number; ttl: number; value: NativeText | null }>()
// Песни, у которых Яндекс отдал текст, но без таймкодов: HokenSync такой не показывает (для диагностики «почему не открылся лирикс»).
const plainOnly = new Set<string>()

export function hasNativePlainText(trackId: string): boolean {
    return plainOnly.has(trackId)
}
const inFlight = new Map<string, Promise<NativeText | null>>()

async function load(trackId: string): Promise<NativeText | null> {
    const lrc = await fetchYandexLyrics(trackId, 'LRC')

    if (lrc.text && SYNCED_LINE.test(lrc.text.trim())) {
        cache.set(trackId, { at: Date.now(), ttl: FOUND_TTL_MS, value: { synced: true, text: lrc.text } })

        return cache.get(trackId)!.value
    }

    // Нет ни одной строки с таймкодом: такой текст HokenSync не показывает и считает, что текста Яндекса нет.
    // Дальше всё как у песни без текста: автопоиск в LRCLIB, а если там пусто — предложение расставить таймкоды самому.
    // Ответ «текста с таймкодами нет» (404 или текст без таймкодов) помним долго, сбой связи — коротко.
    // Яндекс на запрос формата LRC отвечает 404, если синхронизированного текста нет, даже когда есть обычный. Спрашиваем обычный
    // (TEXT): так видно, что у песни текст Яндекса всё-таки есть, просто без таймкодов (HokenSync его не показывает, его показывает окно Яндекса).
    let plain = lrc.text?.trim() ? lrc.text : null

    if (!plain && lrc.missing) plain = (await fetchYandexLyrics(trackId, 'TEXT')).text

    const missing = lrc.missing || Boolean(plain?.trim())

    if (plain?.trim()) {
        plainOnly.add(trackId)

        // Показываем начало как есть, чтобы увидеть, в каком формате текст.
        const head = plain.trim().slice(0, 240).replace(/\r?\n/g, '⏎')

        dlog(`[HokenSync] Текст Яндекса для песни ${trackId} без таймкодов [мм:сс.хх]. Строк: ${plain.split(/\r?\n/).length}. Начало: ${head}`)
    } else plainOnly.delete(trackId)

    cache.set(trackId, { at: Date.now(), ttl: missing ? MISSING_TTL_MS : FAILED_TTL_MS, value: null })

    return null
}

export async function readNativeText(trackId: string): Promise<NativeText | null> {
    const cached = cache.get(trackId)

    if (cached && Date.now() - cached.at < cached.ttl) return cached.value

    const running = inFlight.get(trackId)

    if (running) return running

    const request = load(trackId).finally(() => {
        inFlight.delete(trackId)
    })

    inFlight.set(trackId, request)

    return request
}
