import type { WordLine } from './lyricsfile'
import {
    loadDisabledMap,
    loadLyricsDatabase,
    makeLyricsKey,
    saveDisabledMap,
    saveLyricsDatabase,
    type SavedLyrics,
} from './storage'

import { t } from './i18n'
import { getEditedCachedLyrics, restoreEditedCachedLyrics, type CachedLyrics } from './lyrics-cache'
import { dwarn } from './log'
// Версия схемы резервной копии. Если формат когда-нибудь изменится, импорт сможет распознать старые файлы.
export const BACKUP_SCHEMA = 1

interface BackupFile {
    app: 'HokenSync'
    schema: number
    exportedAt: string
    lyrics: SavedLyrics[]
    disabled: Record<string, boolean>
    // Найденные тексты, которые пользователь правил (хранятся в IndexedDB). Старые копии этого поля не имеют.
    found?: CachedLyrics[]
}

export async function createBackup(): Promise<{ fileName: string; content: string; count: number }> {
    const lyrics = Object.values(loadLyricsDatabase()).filter((item) => item?.lrc?.trim())
    const found = await getEditedCachedLyrics().catch((error) => {
        dwarn('[HokenSync] Не удалось прочитать правленые найденные тексты для копии:', error)
        return [] as CachedLyrics[]
    })
    const now = new Date()

    const file: BackupFile = {
        app: 'HokenSync',
        schema: BACKUP_SCHEMA,
        exportedAt: now.toISOString(),
        lyrics,
        disabled: loadDisabledMap(),
        found,
    }

    const day = now.toISOString().slice(0, 10)

    return {
        fileName: `HokenSync-backup-${day}.json`,
        content: JSON.stringify(file, null, 2),
        count: lyrics.length + found.length,
    }
}

export interface RestoreResult {
    added: number
    updated: number
    skipped: number
}

function isValidEntry(value: unknown): value is SavedLyrics {
    const item = value as SavedLyrics | null

    return Boolean(
        item &&
        typeof item.title === 'string' &&
        typeof item.artist === 'string' &&
        typeof item.lrc === 'string' &&
        item.lrc.trim(),
    )
}

const MAX_TEXT_LENGTH = 200_000

// Обложки приходят с серверов Яндекса (avatars.yandex.net и т.п.). Из файла копии принимаем только их и data:image:
// чужой адрес заставил бы приложение при открытии списка обратиться к стороннему серверу.
const COVER_HOST = /(^|\.)yandex\.(net|ru|com|by|kz|uz)$/i

export function isTrustedCoverUrl(value: string): boolean {
    if (/^data:image\//i.test(value)) return true

    try {
        const url = new URL(value)

        return url.protocol === 'https:' && COVER_HOST.test(url.hostname)
    } catch {
        return false
    }
}

const isFiniteNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)

// Пословная разметка из копии: только строки и слова с числовым временем, с разумными пределами размера.
function sanitizeWords(value: unknown): WordLine[] | undefined {
    if (!Array.isArray(value)) return undefined

    const lines: WordLine[] = []

    for (const raw of value.slice(0, 3000)) {
        const line = raw as Partial<WordLine> | null

        if (!line || typeof line.text !== 'string' || !isFiniteNumber(line.start) || !isFiniteNumber(line.end) || !Array.isArray(line.words)) continue

        const words = line.words
            .slice(0, 300)
            .filter((word) => word && typeof word.text === 'string' && isFiniteNumber(word.start) && isFiniteNumber(word.end))
            .map((word) => ({ text: word.text.slice(0, 200), start: word.start, end: word.end }))

        if (words.length) lines.push({ text: line.text.slice(0, 1000), start: line.start, end: line.end, words })
    }

    return lines.length ? lines : undefined
}

// Из файла берём только известные поля нужных типов: чужие или испорченные значения не попадают в хранилище,
// а обложка принимается только как ссылка https на сервер Яндекса или data:image.
function sanitizeEntry(item: SavedLyrics): SavedLyrics {
    const entry: SavedLyrics = {
        title: item.title.slice(0, 500),
        artist: item.artist.slice(0, 500),
        lrc: item.lrc.slice(0, MAX_TEXT_LENGTH),
        savedAt: isFiniteNumber(item.savedAt) ? item.savedAt : 0,
    }

    if (isFiniteNumber(item.duration) && item.duration > 0) entry.duration = item.duration
    if (typeof item.album === 'string') entry.album = item.album.slice(0, 500)
    if (typeof item.trackId === 'string' || typeof item.trackId === 'number') entry.trackId = String(item.trackId)
    if (item.fromFound === true) entry.fromFound = true
    if (typeof item.coverUrl === 'string' && isTrustedCoverUrl(item.coverUrl)) entry.coverUrl = item.coverUrl

    const words = sanitizeWords(item.words)

    if (words) entry.words = words

    if (Array.isArray(item.sections)) {
        entry.sections = item.sections
            .filter((mark) => mark && isFiniteNumber(mark.before) && typeof mark.label === 'string')
            .map((mark) => ({ before: mark.before, label: mark.label.slice(0, 100) }))
    }

    return entry
}

// Объединяет копию с текущими данными: новые песни добавляются, у совпавших остаётся более свежая версия.
function isValidFoundEntry(value: unknown): value is CachedLyrics {
    const item = value as CachedLyrics | null

    return Boolean(
        item &&
        typeof item.title === 'string' &&
        typeof item.artist === 'string' &&
        typeof item.syncedLyrics === 'string' &&
        item.syncedLyrics.trim(),
    )
}

export async function restoreBackup(content: string): Promise<RestoreResult> {
    let data: Partial<BackupFile>

    try {
        data = JSON.parse(content) as Partial<BackupFile>
    } catch {
        throw new Error(t('Это не файл резервной копии HokenSync.'))
    }

    if (data.app !== 'HokenSync' || !Array.isArray(data.lyrics)) {
        throw new Error(t('Это не файл резервной копии HokenSync.'))
    }

    if (typeof data.schema === 'number' && data.schema > BACKUP_SCHEMA) {
        throw new Error(t('Копия создана более новой версией HokenSync. Обнови аддон.'))
    }

    const database = loadLyricsDatabase()
    const result: RestoreResult = { added: 0, updated: 0, skipped: 0 }

    for (const raw of data.lyrics as unknown[]) {
        if (!isValidEntry(raw)) {
            result.skipped += 1
            continue
        }

        const entry = sanitizeEntry(raw)
        const key = makeLyricsKey(entry.artist, entry.title)
        const existing = database[key]

        if (!existing) {
            database[key] = entry
            result.added += 1
        } else if ((entry.savedAt ?? 0) > (existing.savedAt ?? 0)) {
            database[key] = entry
            result.updated += 1
        } else {
            result.skipped += 1
        }
    }

    if (!saveLyricsDatabase(database)) {
        throw new Error(t('Не хватает места в хранилище приложения. Копия не загружена.'))
    }

    if (Array.isArray(data.found)) {
        const valid = data.found.filter(isValidFoundEntry)
        const found = await restoreEditedCachedLyrics(valid)

        result.added += found.added
        result.updated += found.updated
        result.skipped += found.skipped + (data.found.length - valid.length)
    }

    if (data.disabled && typeof data.disabled === 'object' && !Array.isArray(data.disabled)) {
        const disabled: Record<string, boolean> = {}

        for (const [key, value] of Object.entries(data.disabled)) {
            if (value === true && typeof key === 'string' && key.length < 1100) disabled[key] = true
        }

        saveDisabledMap({ ...loadDisabledMap(), ...disabled })
    }

    return result
}
