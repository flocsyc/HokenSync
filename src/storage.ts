import type { WordLine } from './lyricsfile'
import type { LyricsLine, SectionMark } from './lyrics'
import { emitLyricsChange } from './lyrics-events'
import { makeTrackKey } from './keys'
import { dwarn, derror } from './log'

const STORAGE_KEY = 'hokensync.customLyrics.v2'
const DRAFT_STORAGE_KEY = 'hokensync.drafts.v1'

export interface SavedLyrics {
    title: string
    artist: string
    duration?: number
    lrc: string
    savedAt: number
    coverUrl?: string
    album?: string
    sections?: SectionMark[]
    // Свой текст сделан из найденного: на вкладке «Найденный текст» сам текст не показывается.
    fromFound?: boolean
    // id песни в Яндекс Музыке: по нему песню можно включить из «Мои тексты».
    trackId?: string
    // Пословная разметка (из TTML-файла или найденного текста). К строкам подключается только там, где совпал текст.
    words?: WordLine[]
}

export interface SyncDraft {
    title: string
    artist: string
    duration?: number
    lines: LyricsLine[]
    currentIndex: number
    mode?: 'sync' | 'review' | 'review-break' | 'resync' | 'resync-review' | 'resync-break'
    reviewIndex?: number
    sections?: SectionMark[]
}

type SavedLyricsDatabase = Record<string, SavedLyrics>
type DraftDatabase = Record<string, SyncDraft>

export function makeLyricsKey(artist: string, title: string): string {
    return makeTrackKey(title, artist)
}

// Разобранные данные localStorage держим в памяти: watcher и перехват запросов читают их
// каждые полсекунды, а разбирать всю базу текстов заново на каждый вызов дорого.
// Пишет в эти ключи только этот модуль; изменения из других окон приходят через событие storage.
const storageCache = new Map<string, unknown>()

window.addEventListener('storage', (event) => {
    if (event.key === null) storageCache.clear()
    else storageCache.delete(event.key)
})

type StorageErrorListener = (error: unknown) => void

const storageErrorListeners = new Set<StorageErrorListener>()

// Подписка на ошибки записи (например, переполнено хранилище): интерфейс показывает уведомление.
export function onStorageError(listener: StorageErrorListener): () => void {
    storageErrorListeners.add(listener)

    return () => {
        storageErrorListeners.delete(listener)
    }
}

function readStorage<T>(key: string, fallback: T): T {
    if (storageCache.has(key)) return storageCache.get(key) as T

    try {
        const raw = localStorage.getItem(key)
        const value = raw ? (JSON.parse(raw) as T) : fallback

        storageCache.set(key, value)
        return value
    } catch {
        return fallback
    }
}

// Возвращает false, если записать не удалось: тогда вызывающий код не должен считать данные сохранёнными.
function writeStorage<T>(key: string, value: T): boolean {
    try {
        localStorage.setItem(key, JSON.stringify(value))
        storageCache.set(key, value)
        return true
    } catch (error) {
        // В памяти могла остаться версия, которой нет на диске: перечитаем при следующем обращении.
        storageCache.delete(key)
        derror('[HokenSync] Не удалось сохранить данные в localStorage:', error)

        for (const listener of storageErrorListeners) {
            try {
                listener(error)
            } catch (listenerError) {
                derror('[HokenSync] Ошибка в обработчике ошибки хранилища:', listenerError)
            }
        }

        return false
    }
}

// Копия словаря: правки вызывающего кода не должны менять кэш до успешной записи.
function readDictionary<T>(key: string): Record<string, T> {
    return { ...readStorage<Record<string, T>>(key, {}) }
}

export function loadLyricsDatabase(): SavedLyricsDatabase {
    return readDictionary<SavedLyrics>(STORAGE_KEY)
}

export function saveLyricsDatabase(database: SavedLyricsDatabase): boolean {
    return writeStorage(STORAGE_KEY, { ...database })
}

// Только точное совпадение «артист + название». Поиска по одному названию нет:
// иначе текст одной песни подставлялся бы другой песне с таким же названием.
export function getSavedLyrics(title: string | null, artist: string | null): SavedLyrics | null {
    if (!title) {
        return null
    }

    // Только чтение: копия словаря не нужна.
    const saved = readStorage<SavedLyricsDatabase>(STORAGE_KEY, {})[makeLyricsKey(artist ?? '', title)]

    return saved && saved.lrc ? saved : null
}

export function getAllSavedLyrics(): SavedLyrics[] {
    return Object.values(loadLyricsDatabase())
        .filter((lyrics) => Boolean(lyrics?.lrc?.trim()))
        .sort((a, b) => b.savedAt - a.savedAt)
}

// false — текст не записан (например, переполнено хранилище).
export function saveLyrics(lyrics: SavedLyrics): boolean {
    const database = loadLyricsDatabase()
    const key = makeLyricsKey(lyrics.artist, lyrics.title)

    // Пометка «сделан из найденного» остаётся при любых правках и пропадает вместе с самим текстом.
    database[key] = {
        ...lyrics,
        fromFound: lyrics.fromFound ?? database[key]?.fromFound,
        trackId: lyrics.trackId ?? database[key]?.trackId,
        // Правки текста не стирают слова: к изменённым строкам они просто не подключатся.
        words: lyrics.words ?? database[key]?.words,
    }

    const saved = saveLyricsDatabase(database)

    // Пользователь добавил или поправил свой текст: значит, текст для песни снова нужен.
    if (isLyricsOff(lyrics.artist, lyrics.title)) setLyricsOff(lyrics.artist, lyrics.title, false)

    emitLyricsChange()

    return saved
}

export function deleteLyrics(artist: string, title: string): boolean {
    const database = loadLyricsDatabase()
    delete database[makeLyricsKey(artist, title)]

    const saved = saveLyricsDatabase(database)

    emitLyricsChange()

    return saved
}

export function loadDraft(artist: string, title: string): SyncDraft | null {
    const database = readStorage<DraftDatabase>(DRAFT_STORAGE_KEY, {})
    const draft = database[makeLyricsKey(artist, title)]
    // Копия: экран разметки меняет черновик на месте.
    return draft ? structuredClone(draft) : null
}

export function saveDraft(draft: SyncDraft): boolean {
    const database = readDictionary<SyncDraft>(DRAFT_STORAGE_KEY)
    database[makeLyricsKey(draft.artist, draft.title)] = structuredClone(draft)
    return writeStorage(DRAFT_STORAGE_KEY, database)
}

export function deleteDraft(artist: string, title: string): void {
    const database = readDictionary<SyncDraft>(DRAFT_STORAGE_KEY)
    delete database[makeLyricsKey(artist, title)]
    writeStorage(DRAFT_STORAGE_KEY, database)
}

// Набранный, но ещё не размеченный текст: живёт до перезапуска приложения (sessionStorage).
const TEXT_DRAFT_KEY = 'hokensync.textDraft.v1'

function readTextDrafts(): Record<string, string> {
    try {
        const raw = sessionStorage.getItem(TEXT_DRAFT_KEY)
        return raw ? (JSON.parse(raw) as Record<string, string>) : {}
    } catch {
        return {}
    }
}

function writeTextDrafts(database: Record<string, string>): void {
    try {
        sessionStorage.setItem(TEXT_DRAFT_KEY, JSON.stringify(database))
    } catch (error) {
        dwarn('[HokenSync] Не удалось сохранить набранный текст:', error)
    }
}

export function loadTextDraft(artist: string, title: string): string {
    return readTextDrafts()[makeLyricsKey(artist, title)] ?? ''
}

export function saveTextDraft(artist: string, title: string, text: string): void {
    const database = readTextDrafts()
    const key = makeLyricsKey(artist, title)

    if (text.trim()) database[key] = text
    else delete database[key]

    writeTextDrafts(database)
}

export function clearTextDraft(artist: string, title: string): void {
    saveTextDraft(artist, title, '')
}

// Тумблер «использовать свой текст» для конкретной песни: текст остаётся сохранённым, но не подставляется.
const DISABLED_KEY = 'hokensync.disabledLyrics.v1'

function readDisabled(): Record<string, boolean> {
    return readDictionary<boolean>(DISABLED_KEY)
}

export function isCustomLyricsDisabled(artist: string, title: string): boolean {
    return Boolean(readStorage<Record<string, boolean>>(DISABLED_KEY, {})[makeLyricsKey(artist, title)])
}

export function setCustomLyricsDisabled(artist: string, title: string, disabled: boolean): void {
    const database = readDisabled()
    const key = makeLyricsKey(artist, title)

    if (disabled) database[key] = true
    else delete database[key]

    writeStorage(DISABLED_KEY, database)
    emitLyricsChange()
}

// Тумблер «без текста» для конкретной песни: HokenSync ничего не ищет и не показывает, как будто текста нет.
// Все тексты (свой, найденный, Яндекса) остаются на месте, просто не используются.
const LYRICS_OFF_KEY = 'hokensync.lyricsOff.v1'

export function isLyricsOff(artist: string, title: string): boolean {
    return Boolean(readStorage<Record<string, boolean>>(LYRICS_OFF_KEY, {})[makeLyricsKey(artist, title)])
}

export function setLyricsOff(artist: string, title: string, off: boolean): void {
    const database = readDictionary<boolean>(LYRICS_OFF_KEY)
    const key = makeLyricsKey(artist, title)

    if (off) database[key] = true
    else delete database[key]

    writeStorage(LYRICS_OFF_KEY, database)
    emitLyricsChange()
}

// «Оставить без текста» в меню найденного текста: HokenSync не ищет и не показывает найденный текст этой песни,
// будто ничего не нашёл. Свой текст и текст Яндекса не затрагиваются; сам найденный текст остаётся в кэше.
const FOUND_DISABLED_KEY = 'hokensync.foundDisabled.v1'

export function isFoundDisabled(artist: string, title: string): boolean {
    return Boolean(readStorage<Record<string, boolean>>(FOUND_DISABLED_KEY, {})[makeLyricsKey(artist, title)])
}

export function setFoundDisabled(artist: string, title: string, disabled: boolean): void {
    const database = readDictionary<boolean>(FOUND_DISABLED_KEY)
    const key = makeLyricsKey(artist, title)

    if (disabled) database[key] = true
    else delete database[key]

    writeStorage(FOUND_DISABLED_KEY, database)
    emitLyricsChange()
}

// Сохранённый текст, который нужно подставлять в плеер (с учётом тумблера).
export function getActiveSavedLyrics(title: string | null, artist: string | null): SavedLyrics | null {
    const saved = getSavedLyrics(title, artist)

    if (!saved) return null

    return isCustomLyricsDisabled(saved.artist, saved.title) ? null : saved
}

export function loadDisabledMap(): Record<string, boolean> {
    return readDisabled()
}

export function saveDisabledMap(map: Record<string, boolean>): boolean {
    return writeStorage(DISABLED_KEY, { ...map })
}

// Тексты, опубликованные в LRCLIB: чтобы не отправить один и тот же текст второй раз.
const PUBLISHED_KEY = 'hokensync.published.v1'

export interface PublishedMark {
    publishedAt: number
    // Сколько строк было в опубликованной версии: если текст потом поправили, это видно.
    lrcLength: number
}

export function getPublishedMark(artist: string, title: string): PublishedMark | null {
    return readStorage<Record<string, PublishedMark>>(PUBLISHED_KEY, {})[makeLyricsKey(artist, title)] ?? null
}

export function setPublishedMark(artist: string, title: string, mark: PublishedMark): boolean {
    const database = readDictionary<PublishedMark>(PUBLISHED_KEY)
    database[makeLyricsKey(artist, title)] = mark
    return writeStorage(PUBLISHED_KEY, database)
}

// Песни, для которых пользователь выбрал текст HokenSync вместо родного текста Яндекс Музыки (по id трека).
const PREFER_FOUND_KEY = 'hokensync:prefer-found'

function loadPreferFound(): Record<string, boolean> {
    try {
        const value: unknown = JSON.parse(localStorage.getItem(PREFER_FOUND_KEY) ?? '{}')

        return value && typeof value === 'object' ? (value as Record<string, boolean>) : {}
    } catch {
        return {}
    }
}

export function isFoundLyricsPreferred(trackId: string | number): boolean {
    return loadPreferFound()[String(trackId)] === true
}

// Песни, для которых пользователь сам выбрал текст Яндекса вместо текста HokenSync с пословной разметкой (по id трека).
// Пока выбора нет, текст с пословной разметкой ставится выше текста Яндекса сам.
const CHOSE_NATIVE_KEY = 'hokensync:chose-native'

function loadChoseNative(): Record<string, boolean> {
    try {
        const value: unknown = JSON.parse(localStorage.getItem(CHOSE_NATIVE_KEY) ?? '{}')

        return value && typeof value === 'object' ? (value as Record<string, boolean>) : {}
    } catch {
        return {}
    }
}

export function isNativeLyricsChosen(trackId: string | number): boolean {
    return loadChoseNative()[String(trackId)] === true
}

export function setNativeLyricsChosen(trackId: string | number, chosen: boolean): void {
    const map = loadChoseNative()
    const key = String(trackId)

    if (chosen) map[key] = true
    else delete map[key]

    try {
        localStorage.setItem(CHOSE_NATIVE_KEY, JSON.stringify(map))
    } catch {
        // Нет места — выбор просто не запомнится.
    }
}

export function setFoundLyricsPreferred(trackId: string | number, preferred: boolean): void {
    const map = loadPreferFound()
    const key = String(trackId)

    if (preferred) map[key] = true
    else delete map[key]

    try {
        localStorage.setItem(PREFER_FOUND_KEY, JSON.stringify(map))
    } catch {
        // Нет места — выбор просто не запомнится.
    }

    emitLyricsChange()
}
