// Автопоиск текстов HokenSync (LRCLIB). Раньше здесь же жила подмена текста в плеере Яндекс Музыки через его
// внутреннее состояние; в режиме SDK она не работает и убрана: тексты показывает страница текста HokenSync.
import { dlog, dwarn } from '../log'
import { getActiveSavedLyrics, isFoundDisabled, isFoundLyricsPreferred, isLyricsOff, isNativeLyricsChosen } from '../storage'
import { getCurrentTrack } from '../pulsesync'
import { getLyricsSource } from '../lyrics-source'
import {
    getCachedLyrics,
    saveCachedLyrics,
    markLyricsNotFound,
    hasLyricsNotFound,
    hasLyricsUncertain,
} from '../lyrics-cache'
import { findLyricsVariants, getCachedVariants } from '../lyrics-find'
import { getSearchLimitUntil } from '../lyrics-search'
import { FULL_WORDS_COVERAGE, wordCoverage } from '../lyricsfile'
import { makeTrackKey } from '../keys'

function makeKey(title: string, artist: string): string {
    return makeTrackKey(title, artist)
}

// Автопоиск HokenSync: запускается, когда PulseSync закончил поиск и ничего не нашёл.
// Уверенный вариант (название, артист, длительность, есть таймкоды) кладётся в кэш и дальше подставляется
// так же, как найденный PulseSync. Остальные варианты ждут выбора пользователя.
const AUTO_SEARCH_RETRY_MS = 30 * 1000
// Каждая следующая неудача подряд удваивает паузу, но не дольше 10 минут: без VPN LRCLIB может быть недоступен часами.
const AUTO_SEARCH_MAX_RETRY_MS = 10 * 60 * 1000
// Лимит LRCLIB: повторяем реже, чтобы не продлевать его своими запросами.
const AUTO_SEARCH_LIMIT_RETRY_MS = 30 * 1000
const autoSearchRunning = new Set<string>()
const autoSearchRetryAt = new Map<string, number>()
// Сколько раз подряд автопоиск не удался (общий счётчик: недоступна сеть, а не конкретная песня).
let autoSearchFailures = 0
// До этого момента автопоиск не запускается ни для одной песни: сеть или LRCLIB недоступны.
let autoSearchPausedUntil = 0
// Почему последний автопоиск не удался: нет связи с LRCLIB или сам сервер недоступен (5xx).
const autoSearchFailed = new Map<string, 'network' | 'server' | 'limit'>()
// Последняя причина сбоя: пауза после него общая для всех песен, а запись в autoSearchFailed есть только у той, где поиск упал.
let autoSearchLastFailure: 'network' | 'server' | 'limit' | null = null

export function isHokenSearchRunning(title: string, artist: string): boolean {
    return autoSearchRunning.has(makeKey(title, artist))
}

export function getHokenSearchFailure(title: string, artist: string): 'network' | 'server' | 'limit' | null {
    const failure = autoSearchFailed.get(makeKey(title, artist))

    if (failure) return failure

    // Пока идёт пауза после сбоя, поиск для других песен не запускается и своей ошибки у них нет: показываем общую.
    if (autoSearchLastFailure && autoSearchPausedUntil > Date.now()) return autoSearchLastFailure

    // Лимит общий для всех треков: пока он действует, автопоиск не запускается, и меню должно это показать.
    const limitUntil = getSearchLimitUntil()

    return limitUntil !== null && limitUntil > Date.now() ? 'limit' : null
}

async function startAutoSearch(
    track: NonNullable<ReturnType<typeof getCurrentTrack>>,
    key: string,
): Promise<void> {
    autoSearchRunning.add(key)

    try {
        const variants = await findLyricsVariants(
            {
                title: track.title,
                artist: track.artist,
                duration: track.duration,
                baseTitle: track.baseTitle,
                version: track.version,
            },
            false,
            true,
        )

        // Ответ получили, значит связь есть: старую ошибку убираем.
        autoSearchFailed.delete(key)
        autoSearchFailures = 0
        autoSearchLastFailure = null

        const best = variants.find((variant) => variant.confident)

        if (!best) return

        await saveCachedLyrics({
            title: track.title,
            artist: track.artist,
            // Длительность самой записи LRCLIB (не трека): по ней видно, на какую версию рассчитан текст.
            duration: best.duration,
            plainLyrics: best.plain || undefined,
            syncedLyrics: best.synced,
            foundBy: 'hokensync',
            words: best.words,
        })

        dlog(
            '[HokenSync] PulseSync текст не нашёл, нашёл HokenSync:',
            track.artist,
            '-',
            track.title,
            '→',
            best.artistName,
            '-',
            best.trackName,
        )
    } catch (error) {
        // Нет связи или сервер LRCLIB недоступен: «не найден» не ставим, повторим позже.
        dwarn('[HokenSync] Автопоиск текста не удался:', error)
        // 429: LRCLIB ограничил запросы; 5xx: сервер сам не отвечает; остальное считаем отсутствием связи.
        const message = error instanceof Error ? error.message : ''
        const failure = message === 'LRCLIB 429'
            ? 'limit'
            : /^LRCLIB 5\d\d$/.test(message) ? 'server' : 'network'

        autoSearchFailures += 1

        const baseDelay = failure === 'limit' ? AUTO_SEARCH_LIMIT_RETRY_MS : AUTO_SEARCH_RETRY_MS
        const delay = Math.min(AUTO_SEARCH_MAX_RETRY_MS, baseDelay * 2 ** Math.min(autoSearchFailures - 1, 10))

        autoSearchRetryAt.set(key, Date.now() + delay)
        autoSearchPausedUntil = Date.now() + delay
        autoSearchFailed.set(key, failure)
        autoSearchLastFailure = failure
    } finally {
        autoSearchRunning.delete(key)
    }
}

// Песни, для которых за этот сеанс уже искали текст с пословной разметкой.
const wordProbed = new Set<string>()

// У песни есть текст Яндекса. Текст HokenSync с пословной разметкой лучше (слова подсвечиваются), поэтому один раз за сеанс
// на песню ищем его в LRCLIB тем же поиском, что и автопоиск, и сохраняем результат только если у него есть слова. Без слов
// ничего не сохраняем: текст Яндекса остаётся как есть. Выбор пользователя (текст Яндекса вручную) не трогаем.
export async function ensureWordProbe(track: NonNullable<ReturnType<typeof getCurrentTrack>>): Promise<void> {
    const key = makeKey(track.title, track.artist)

    if (isLyricsOff(track.artist, track.title) || isFoundDisabled(track.artist, track.title)) return
    if (wordProbed.has(key) || autoSearchRunning.has(key)) return
    if (getActiveSavedLyrics(track.title, track.artist)) return
    if (isNativeLyricsChosen(track.id) || isFoundLyricsPreferred(track.id)) return

    const cached = await getCachedLyrics(track.title, track.artist)

    if (cached?.syncedLyrics?.trim()) return

    const limitUntil = getSearchLimitUntil()

    // Пауза после сбоя или лимит LRCLIB: попробуем в другой раз.
    if (autoSearchPausedUntil > Date.now() || (limitUntil !== null && limitUntil > Date.now())) return

    wordProbed.add(key)

    try {
        const variants = await findLyricsVariants({ title: track.title, baseTitle: track.baseTitle, artist: track.artist, duration: track.duration, version: track.version }, false, true)
        const best = variants.find((variant) => variant.confident && variant.words?.length)

        if (!best) return

        await saveCachedLyrics({
            title: track.title,
            artist: track.artist,
            // Длительность самой записи LRCLIB (не трека): по ней видно, на какую версию рассчитан текст.
            duration: best.duration,
            plainLyrics: best.plain || undefined,
            syncedLyrics: best.synced,
            foundBy: 'hokensync',
            words: best.words,
        })

        dlog('[HokenSync] У песни есть текст Яндекса, но нашли текст с пословной разметкой:', track.artist, '-', track.title)
    } catch {
        // Нет связи или лимит: в этот раз не вышло, повторим при следующей проверке.
        wordProbed.delete(key)
    }
}

// Песни, для которых за этот сеанс уже искали более полную пословную разметку.
const wordUpgraded = new Set<string>()

// Найденный HokenSync текст размечен по словам только у части строк (подсветка шла бы то по словам, то по строкам), а у другой
// записи LRCLIB слова есть у всех строк: заменяем. Правленные вручную тексты (выбранные из списка версий или с правками)
// не трогаем. Один поиск за сеанс на песню; если полной записи нет, остаётся как было.
export async function ensureFullWords(track: NonNullable<ReturnType<typeof getCurrentTrack>>): Promise<void> {
    const key = makeKey(track.title, track.artist)

    if (isLyricsOff(track.artist, track.title) || isFoundDisabled(track.artist, track.title)) return
    if (wordUpgraded.has(key) || autoSearchRunning.has(key)) return
    if (getActiveSavedLyrics(track.title, track.artist)) return

    const cached = await getCachedLyrics(track.title, track.artist)

    if (!cached || cached.foundBy !== 'hokensync' || cached.edited || cached.picked || !cached.syncedLyrics?.trim() || !cached.words?.length) return

    const current = wordCoverage(cached.syncedLyrics, cached.words)

    if (current >= FULL_WORDS_COVERAGE) return

    const limitUntil = getSearchLimitUntil()

    if (autoSearchPausedUntil > Date.now() || (limitUntil !== null && limitUntil > Date.now())) return

    wordUpgraded.add(key)

    try {
        const variants = await findLyricsVariants({ title: track.title, baseTitle: track.baseTitle, artist: track.artist, duration: track.duration, version: track.version }, false, true)
        const best = variants.find((variant) => variant.confident && variant.words?.length && wordCoverage(variant.synced, variant.words) >= FULL_WORDS_COVERAGE)

        if (!best) return

        await saveCachedLyrics({
            title: track.title,
            artist: track.artist,
            duration: best.duration,
            plainLyrics: best.plain || undefined,
            syncedLyrics: best.synced,
            foundBy: 'hokensync',
            words: best.words,
            coverUrl: cached.coverUrl,
            trackId: cached.trackId,
        })

        dlog(`[HokenSync] Слова размечены у ${Math.round(current * 100)}% строк, нашли запись с полной разметкой:`, track.artist, '-', track.title)
    } catch {
        // Нет связи или лимит: попробуем при следующем заходе на песню.
        wordUpgraded.delete(key)
    }
}

// Автопоиск для режима SDK, где страницы Яндекс Музыки не видно и наблюдатель ниже не работает.
// Запускается, когда у песни нет ни своего текста, ни текста Яндекса, ни найденного раньше. Условия те же, что у наблюдателя:
// не искать, пока идёт поиск, пауза после сбоя или лимит LRCLIB, и не повторять поиск, если уже выяснили, что текста нет.
// Найденный уверенный вариант кладётся в кэш (это вызывает событие изменения текстов, и страница текста открывается).
export async function ensureAutoSearch(track: NonNullable<ReturnType<typeof getCurrentTrack>>): Promise<void> {
    const trackKey = makeKey(track.title, track.artist)

    if (isLyricsOff(track.artist, track.title) || isFoundDisabled(track.artist, track.title)) return
    if (getActiveSavedLyrics(track.title, track.artist)) return
    // У песни есть текст Яндекса: ищем сами, только если пользователь попросил текст HokenSync.
    if (getLyricsSource(track) === 'native' && !isFoundLyricsPreferred(track.id)) return

    const cached = await getCachedLyrics(track.title, track.artist)

    if (cached?.syncedLyrics?.trim()) return

    const limitUntil = getSearchLimitUntil()

    if (
        autoSearchRunning.has(trackKey) ||
        (autoSearchRetryAt.get(trackKey) ?? 0) > Date.now() ||
        autoSearchPausedUntil > Date.now() ||
        (limitUntil !== null && limitUntil > Date.now())
    ) {
        return
    }

    if (
        getCachedVariants(track) === null &&
        ((await hasLyricsUncertain(track.title, track.artist)) || (await hasLyricsNotFound(track.title, track.artist)))
    ) {
        return
    }

    const knownVariants = getCachedVariants(track)

    // Варианты уже есть, но уверенного среди них нет: сами не подставляем, выбор за пользователем.
    if (knownVariants !== null && !knownVariants.some((variant) => variant.confident)) return

    await startAutoSearch(track, trackKey)

    // Искали и не нашли вообще ничего: запоминаем, чтобы не искать заново при каждой смене трека.
    const after = getCachedVariants(track)

    if (after !== null && after.length === 0 && !(await hasLyricsNotFound(track.title, track.artist))) {
        await markLyricsNotFound(track.title, track.artist)
    }
}
