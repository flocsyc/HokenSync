import { dlog, dwarn } from './log'
import type { SectionMark } from './lyrics'
import { makeTrackKey } from './keys'
import { emitLyricsChange } from './lyrics-events'
import type { WordLine } from './lyricsfile'

export interface CachedLyrics {
    key: string
    title: string
    artist: string
    duration?: number
    plainLyrics?: string
    syncedLyrics?: string
    source: 'lrclib'
    savedAt: number
    // Текст нашёл сам HokenSync (иначе его нашёл PulseSync).
    foundBy?: 'hokensync'
    // Найденный текст правили вручную (таймкоды, текст): только такие тексты попадают в «Мои тексты».
    edited?: boolean
    // Версию текста выбрали из списка версий, сам текст не правили. В «Мои тексты» не попадает, но автоматически не заменяется.
    picked?: boolean
    // Метки частей (Куплет, Припев…), которые поставили в найденном тексте: в самом LRC их нет.
    sections?: SectionMark[]
    // Обложка трека: для значка в списке «Мои тексты».
    coverUrl?: string
    // Первоначальный вид найденного текста, запоминается при первой правке: к нему возвращает «Сбросить правки».
    original?: { plainLyrics?: string; syncedLyrics?: string }
    // id песни в Яндекс Музыке: по нему песню можно включить из «Мои тексты».
    trackId?: string
    // Пословная разметка из LRCLIB (Lyricsfile). К строкам подключается только там, где совпали время и текст.
    words?: WordLine[]
    // Строки, которые в общем редакторе оставили без пословных таймкодов (время начала строки).
    skippedLines?: number[]
}

export interface LyricsNotFound {
    key: string
    title: string
    artist: string
    source: 'not-found'
    savedAt: number
}

// У песни в LRCLIB есть текст, но среди найденных нет уверенного совпадения: помним, чтобы не искать заново при каждом запуске.
export interface LyricsUncertain {
    key: string
    title: string
    artist: string
    source: 'uncertain'
    savedAt: number
}

type CacheRecord = CachedLyrics | LyricsNotFound | LyricsUncertain

const DB_NAME = 'hokensync-lyrics-cache'
const DB_VERSION = 1
const STORE_NAME = 'lyrics'
const NOT_FOUND_TTL_MS = 7 * 24 * 60 * 60 * 1000
const UNCERTAIN_TTL_MS = 7 * 24 * 60 * 60 * 1000

let dbPromise: Promise<IDBDatabase> | null = null

export function makeLyricsCacheKey(title: string, artist: string): string {
    return makeTrackKey(title, artist)
}

function makeLyricsNotFoundKey(title: string, artist: string): string {
    return `not-found|${makeLyricsCacheKey(title, artist)}`
}

function makeLyricsUncertainKey(title: string, artist: string): string {
    return `uncertain|${makeLyricsCacheKey(title, artist)}`
}

function openDatabase(): Promise<IDBDatabase> {
    if (dbPromise) {
        return dbPromise
    }

    dbPromise = new Promise((resolve, reject) => {
        const request = indexedDB.open(DB_NAME, DB_VERSION)

        request.onupgradeneeded = () => {
            const db = request.result

            if (!db.objectStoreNames.contains(STORE_NAME)) {
                db.createObjectStore(STORE_NAME, { keyPath: 'key' })
            }
        }

        request.onsuccess = () => resolve(request.result)

        request.onerror = () => {
            dbPromise = null
            reject(request.error)
        }

        request.onblocked = () => {
            dwarn('[HokenSync] IndexedDB открытие заблокировано')
        }
    })

    return dbPromise
}

export async function saveCachedLyrics(
    entry: Omit<CachedLyrics, 'key' | 'source' | 'savedAt'> & { savedAt?: number },
): Promise<void> {
    if (!entry.plainLyrics && !entry.syncedLyrics) {
        return
    }

    const db = await openDatabase()

    const value: CachedLyrics = {
        ...entry,
        key: makeLyricsCacheKey(entry.title, entry.artist),
        source: 'lrclib',
        savedAt: entry.savedAt ?? Date.now(),
    }

    await new Promise<void>((resolve, reject) => {
        const transaction = db.transaction(STORE_NAME, 'readwrite')
        const store = transaction.objectStore(STORE_NAME)

        store.put(value)
        store.delete(makeLyricsNotFoundKey(entry.title, entry.artist))
        store.delete(makeLyricsUncertainKey(entry.title, entry.artist))

        transaction.oncomplete = () => resolve()
        transaction.onerror = () => reject(transaction.error)
        transaction.onabort = () => reject(transaction.error)
    })

    emitLyricsChange()
}

export async function getCachedLyrics(title: string, artist: string): Promise<CachedLyrics | null> {
    const db = await openDatabase()
    const key = makeLyricsCacheKey(title, artist)

    return new Promise<CachedLyrics | null>((resolve, reject) => {
        const transaction = db.transaction(STORE_NAME, 'readonly')
        const request = transaction.objectStore(STORE_NAME).get(key)

        request.onsuccess = () => {
            const value = request.result as CacheRecord | undefined

            if (!value || value.source !== 'lrclib') {
                resolve(null)
                return
            }

            resolve(value)
        }

        request.onerror = () => reject(request.error)
    })
}

// Найденные тексты, которые пользователь правил вручную (для списка «Мои тексты»).
export async function getEditedCachedLyrics(): Promise<CachedLyrics[]> {
    const db = await openDatabase()

    return new Promise<CachedLyrics[]>((resolve, reject) => {
        const transaction = db.transaction(STORE_NAME, 'readonly')
        const request = transaction.objectStore(STORE_NAME).getAll()

        request.onsuccess = () => {
            const records = (request.result as CacheRecord[] | undefined) ?? []

            resolve(
                records
                    .filter((record): record is CachedLyrics => record.source === 'lrclib' && record.edited === true)
                    .filter((record) => Boolean(record.syncedLyrics?.trim()))
                    .sort((a, b) => b.savedAt - a.savedAt),
            )
        }

        request.onerror = () => reject(request.error)
    })
}

// Правленому найденному тексту дописывает обложку, если её ещё нет (для значка в «Мои тексты»).
export async function attachCoverToEditedLyrics(title: string, artist: string, coverUrl: string): Promise<void> {
    const db = await openDatabase()
    const key = makeLyricsCacheKey(title, artist)

    await new Promise<void>((resolve, reject) => {
        const transaction = db.transaction(STORE_NAME, 'readwrite')
        const store = transaction.objectStore(STORE_NAME)
        const request = store.get(key)

        request.onsuccess = () => {
            const value = request.result as CacheRecord | undefined

            if (value && value.source === 'lrclib' && value.edited && !value.coverUrl) {
                store.put({ ...value, coverUrl })
            }
        }

        transaction.oncomplete = () => resolve()
        transaction.onerror = () => reject(transaction.error)
        transaction.onabort = () => reject(transaction.error)
    })
}

// Возвращает правленый найденный текст к первоначальному виду: без правок, меток и изменённых таймкодов.
// Если первоначальный вид не сохранился (правки сделаны до этой функции), запись удаляется и текст найдётся заново.
export async function resetEditedLyrics(title: string, artist: string): Promise<'restored' | 'removed' | 'none'> {
    const db = await openDatabase()
    const key = makeLyricsCacheKey(title, artist)

    return new Promise<'restored' | 'removed' | 'none'>((resolve, reject) => {
        const transaction = db.transaction(STORE_NAME, 'readwrite')
        const store = transaction.objectStore(STORE_NAME)
        const request = store.get(key)
        let result: 'restored' | 'removed' | 'none' = 'none'

        request.onsuccess = () => {
            const value = request.result as CacheRecord | undefined

            if (!value || value.source !== 'lrclib' || !value.edited) return

            const original = value.original

            if (original && (original.syncedLyrics || original.plainLyrics)) {
                const restored: CachedLyrics = {
                    key: value.key,
                    title: value.title,
                    artist: value.artist,
                    duration: value.duration,
                    plainLyrics: original.plainLyrics,
                    syncedLyrics: original.syncedLyrics,
                    source: 'lrclib',
                    savedAt: value.savedAt,
                    foundBy: value.foundBy,
                    coverUrl: value.coverUrl,
                    trackId: value.trackId,
                }

                store.put(restored)
                result = 'restored'
            } else {
                store.delete(key)
                result = 'removed'
            }
        }

        transaction.oncomplete = () => {
            resolve(result)
            emitLyricsChange()
        }
        transaction.onerror = () => reject(transaction.error)
        transaction.onabort = () => reject(transaction.error)
    })
}

// Удаляет найденный текст из кэша (кнопка «Удалить» в «Мои тексты»).
export async function deleteCachedLyrics(title: string, artist: string): Promise<void> {
    const db = await openDatabase()
    const key = makeLyricsCacheKey(title, artist)

    await new Promise<void>((resolve, reject) => {
        const transaction = db.transaction(STORE_NAME, 'readwrite')

        transaction.objectStore(STORE_NAME).delete(key)

        transaction.oncomplete = () => resolve()
        transaction.onerror = () => reject(transaction.error)
        transaction.onabort = () => reject(transaction.error)
    })

    emitLyricsChange()
}

// Правленому найденному тексту дописывает id песни, если его ещё нет (по id песню включают из «Мои тексты»).
export async function attachTrackIdToEditedLyrics(title: string, artist: string, trackId: string): Promise<void> {
    const db = await openDatabase()
    const key = makeLyricsCacheKey(title, artist)

    await new Promise<void>((resolve, reject) => {
        const transaction = db.transaction(STORE_NAME, 'readwrite')
        const store = transaction.objectStore(STORE_NAME)
        const request = store.get(key)

        request.onsuccess = () => {
            const value = request.result as CacheRecord | undefined

            if (value && value.source === 'lrclib' && value.edited && !value.trackId) {
                store.put({ ...value, trackId })
            }
        }

        transaction.oncomplete = () => resolve()
        transaction.onerror = () => reject(transaction.error)
        transaction.onabort = () => reject(transaction.error)
    })
}

export async function markLyricsNotFound(title: string, artist: string): Promise<void> {
    const db = await openDatabase()

    const value: LyricsNotFound = {
        key: makeLyricsNotFoundKey(title, artist),
        title,
        artist,
        source: 'not-found',
        savedAt: Date.now(),
    }

    await new Promise<void>((resolve, reject) => {
        const transaction = db.transaction(STORE_NAME, 'readwrite')
        transaction.objectStore(STORE_NAME).put(value)

        transaction.oncomplete = () => resolve()
        transaction.onerror = () => reject(transaction.error)
        transaction.onabort = () => reject(transaction.error)
    })
}

export async function hasLyricsNotFound(title: string, artist: string): Promise<boolean> {
    const db = await openDatabase()
    const key = makeLyricsNotFoundKey(title, artist)

    return new Promise<boolean>((resolve, reject) => {
        const transaction = db.transaction(STORE_NAME, 'readonly')
        const request = transaction.objectStore(STORE_NAME).get(key)

        request.onsuccess = () => {
            const value = request.result as LyricsNotFound | undefined

            if (!value || value.source !== 'not-found') {
                resolve(false)
                return
            }

            if (Date.now() - value.savedAt > NOT_FOUND_TTL_MS) {
                const deleteTransaction = db.transaction(STORE_NAME, 'readwrite')
                deleteTransaction.objectStore(STORE_NAME).delete(key)
                resolve(false)
                return
            }

            resolve(true)
        }

        request.onerror = () => reject(request.error)
    })
}


export async function initLyricsCache(): Promise<void> {
    await openDatabase()
}

function isEditedRecord(record: CacheRecord | undefined): record is CachedLyrics {
    return Boolean(record && record.source === 'lrclib' && (record as CachedLyrics).edited === true)
}

// Очищает автоматически сохранённые тексты и пометки «не найдено».
// Найденные тексты, которые пользователь правил, — его работа: их не трогаем.
// Возвращает, сколько записей удалено.
export async function clearLyricsCache(): Promise<number> {
    const db = await openDatabase()
    let removed = 0

    await new Promise<void>((resolve, reject) => {
        const transaction = db.transaction(STORE_NAME, 'readwrite')
        const request = transaction.objectStore(STORE_NAME).openCursor()

        request.onsuccess = () => {
            const cursor = request.result

            if (!cursor) return

            if (!isEditedRecord(cursor.value as CacheRecord)) {
                cursor.delete()
                removed += 1
            }

            cursor.continue()
        }

        transaction.oncomplete = () => resolve()
        transaction.onerror = () => reject(transaction.error)
        transaction.onabort = () => reject(transaction.error)
    })

    dlog('[HokenSync] База автоматически сохранённых текстов очищена, правленые найденные тексты оставлены. Удалено:', removed)

    return removed
}

// Восстановление правленых найденных текстов из резервной копии.
// Запись из копии заменяет существующую, только если она новее.
export async function restoreEditedCachedLyrics(
    records: CachedLyrics[],
): Promise<{ added: number; updated: number; skipped: number }> {
    const result = { added: 0, updated: 0, skipped: 0 }

    if (!records.length) return result

    const db = await openDatabase()

    await new Promise<void>((resolve, reject) => {
        const transaction = db.transaction(STORE_NAME, 'readwrite')
        const store = transaction.objectStore(STORE_NAME)

        for (const record of records) {
            const key = makeLyricsCacheKey(record.title, record.artist)
            const request = store.get(key)

            request.onsuccess = () => {
                const existing = request.result as CacheRecord | undefined
                const value: CachedLyrics = { ...record, key, source: 'lrclib', edited: true }

                if (!existing || existing.source !== 'lrclib') {
                    store.put(value)
                    store.delete(makeLyricsNotFoundKey(record.title, record.artist))
                    store.delete(makeLyricsUncertainKey(record.title, record.artist))
                    result.added += 1
                } else if (!existing.edited || (record.savedAt ?? 0) > (existing.savedAt ?? 0)) {
                    store.put({
                        ...value,
                        // Первоначальный вид найденного текста сохраняем, если в копии его нет.
                        original: value.original ?? existing.original ??
                            (!existing.edited ? { plainLyrics: existing.plainLyrics, syncedLyrics: existing.syncedLyrics } : undefined),
                    })
                    result.updated += 1
                } else {
                    result.skipped += 1
                }
            }
        }

        transaction.oncomplete = () => resolve()
        transaction.onerror = () => reject(transaction.error)
        transaction.onabort = () => reject(transaction.error)
    })

    emitLyricsChange()

    return result
}

export async function markLyricsUncertain(title: string, artist: string): Promise<void> {
    const db = await openDatabase()

    const value: LyricsUncertain = {
        key: makeLyricsUncertainKey(title, artist),
        title,
        artist,
        source: 'uncertain',
        savedAt: Date.now(),
    }

    await new Promise<void>((resolve, reject) => {
        const transaction = db.transaction(STORE_NAME, 'readwrite')
        transaction.objectStore(STORE_NAME).put(value)

        transaction.oncomplete = () => resolve()
        transaction.onerror = () => reject(transaction.error)
        transaction.onabort = () => reject(transaction.error)
    })
}

export async function hasLyricsUncertain(title: string, artist: string): Promise<boolean> {
    const db = await openDatabase()
    const key = makeLyricsUncertainKey(title, artist)

    return new Promise<boolean>((resolve, reject) => {
        const transaction = db.transaction(STORE_NAME, 'readonly')
        const request = transaction.objectStore(STORE_NAME).get(key)

        request.onsuccess = () => {
            const value = request.result as LyricsUncertain | undefined

            if (!value || value.source !== 'uncertain') {
                resolve(false)
                return
            }

            if (Date.now() - value.savedAt > UNCERTAIN_TTL_MS) {
                const deleteTransaction = db.transaction(STORE_NAME, 'readwrite')
                deleteTransaction.objectStore(STORE_NAME).delete(key)
                resolve(false)
                return
            }

            resolve(true)
        }

        request.onerror = () => reject(request.error)
    })
}
