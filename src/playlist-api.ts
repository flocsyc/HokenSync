// Добавление песен в плейлист Яндекс Музыки запросами к его API (в SDK PulseSync методов плейлистов нет).
// Запросы такие же, как у самого приложения: список плейлистов, создание плейлиста, change-relative с вставкой песен.
// Нужен токен: сначала берём у SDK (если он его отдаёт), иначе тот, что пользователь вставил в поле панели.
// Токен никогда не пишется в журнал.
import { t } from './i18n'
import { dlog } from './log'
import { findHostToken, hostFetch, type PlaylistTrack } from './pulsesync'

const API = 'https://api.music.yandex.net'
const TOKEN_KEY = 'hokensync.yandexToken.v1'
const CHUNK = 100
const CLIENT_HEADER = 'YandexMusicDesktopAppWindows/5.132.0'

export function getStoredToken(): string {
    try {
        return localStorage.getItem(TOKEN_KEY) ?? ''
    } catch {
        return ''
    }
}

export function setStoredToken(token: string): void {
    try {
        const clean = token.trim()

        if (clean) localStorage.setItem(TOKEN_KEY, clean)
        else localStorage.removeItem(TOKEN_KEY)
    } catch {
        // Не сохранилось: токен действует до закрытия панели.
    }
}

// Тело запроса change-relative: вставка песен в позицию at плейлиста с данной ревизией.
export function buildChangeBody(tracks: readonly PlaylistTrack[], at: number, revision: number): string {
    const diff = [{ op: 'insert', at, tracks: tracks.map((track) => (track.albumId ? { id: track.id, albumId: Number(track.albumId) } : { id: track.id })) }]

    return new URLSearchParams({ diff: JSON.stringify(diff), revision: String(revision) }).toString()
}

interface PlaylistInfo {
    kind: number
    title: string
    revision: number
    trackCount: number
}

async function api<T>(token: string, method: 'GET' | 'POST', path: string, body?: string): Promise<T> {
    const response = await hostFetch(`${API}${path}`, {
        method,
        headers: {
            accept: '*/*',
            authorization: `OAuth ${token}`,
            'x-yandex-music-client': CLIENT_HEADER,
            ...(body ? { 'content-type': 'application/x-www-form-urlencoded;charset=UTF-8' } : {}),
        },
        body,
    })

    if (response.status === 401 || response.status === 403) throw new Error(t('Яндекс не принял токен: вставь свежий'))
    if (!response.ok) throw new Error(t('Яндекс ответил ошибкой {status}', { status: response.status }))

    const data = (await response.json()) as { result?: T }

    return data.result as T
}

const TOKEN_PATTERNS = [/(y0[_-][A-Za-z0-9_-]{30,})/, /(AQAAAA[A-Za-z0-9_-]{20,})/, /"(?:access_?token|accessToken|oauth_?token)"\s*:\s*"([A-Za-z0-9_.-]{20,})"/i]

// Токен из любого текста: заголовок «authorization: OAuth …», целый запрос «Copy as fetch» или просто сам токен.
export function extractToken(text: string): string | null {
    const labelled = /OAuth\s+([A-Za-z0-9_.-]{20,})/i.exec(text)

    if (labelled) return labelled[1]!

    for (const pattern of TOKEN_PATTERNS) {
        const found = pattern.exec(text)

        if (found) return found[1]!
    }

    const bare = text.trim()

    return /^[A-Za-z0-9_.-]{30,}$/.test(bare) ? bare : null
}

// Ищет токен в хранилище страницы (localStorage, sessionStorage, cookie). Вызывается только по кнопке «Подключить автоматически».
// В журнал пишутся названия мест, но не значения.
export function findPageToken(): string | null {
    const stores: Array<[string, Storage]> = []

    try {
        stores.push(['localStorage', localStorage], ['sessionStorage', sessionStorage])
    } catch {
        // Хранилище недоступно.
    }

    const names: string[] = []

    for (const [label, store] of stores) {
        for (let index = 0; index < store.length; index += 1) {
            const key = store.key(index)

            if (!key || key.startsWith('hokensync')) continue

            names.push(`${label}:${key}`)

            const value = store.getItem(key) ?? ''

            for (const pattern of TOKEN_PATTERNS) {
                const found = pattern.exec(value)

                if (found) {
                    dlog(`[HokenSync ПЛЕЙЛИСТ] токен найден в ${label}[${key}]`)
                    return found[1]!
                }
            }
        }
    }

    for (const pattern of TOKEN_PATTERNS) {
        const found = pattern.exec(document.cookie)

        if (found) {
            dlog('[HokenSync ПЛЕЙЛИСТ] токен найден в cookie')
            return found[1]!
        }
    }

    dlog('[HokenSync ПЛЕЙЛИСТ] токен в хранилище страницы не найден. Ключи:', names.slice(0, 60))

    return null
}

// Автоматическое подключение: сначала SDK, затем хранилище страницы (найденный токен запоминается). null — не нашлось.
export async function connectAutomatically(): Promise<'sdk' | 'page' | null> {
    if (await findHostToken()) return 'sdk'

    const token = findPageToken()

    if (!token) return null

    setStoredToken(token)

    return 'page'
}

export async function hasAccess(): Promise<boolean> {
    return getStoredToken().trim() !== '' || (await findHostToken()) !== null
}

async function resolveToken(): Promise<string> {
    const token = (await findHostToken()) ?? getStoredToken().trim()

    if (!token) throw new Error(t('Нужен токен Яндекс Музыки: вставь его в раздел «Плейлист» панели потока'))

    return token.replace(/^OAuth\s+/i, '')
}

export interface PlaylistChoice {
    kind: number
    title: string
    trackCount: number
}

// Куда добавлять: готовый плейлист по номеру или новый с таким названием.
export type PlaylistTarget = { kind: number } | { title: string }

let cachedUid: { token: string; uid: number } | null = null

async function accountUid(token: string): Promise<number> {
    if (cachedUid?.token === token) return cachedUid.uid

    const status = await api<{ account?: { uid?: number } }>(token, 'GET', '/account/status')
    const uid = status.account?.uid

    if (!uid) throw new Error(t('Яндекс не вернул id аккаунта'))

    cachedUid = { token, uid }

    return uid
}

// Плейлисты аккаунта для выбора в панели (без «Мне нравится»: он ведёт себя иначе). Нет токена — ошибка с подсказкой.
export async function listPlaylists(): Promise<PlaylistChoice[]> {
    const token = await resolveToken()
    const uid = await accountUid(token)
    const list = await api<PlaylistInfo[]>(token, 'GET', `/users/${uid}/playlists/list`)

    return list.filter((playlist) => playlist.kind !== 3).map((playlist) => ({ kind: playlist.kind, title: playlist.title, trackCount: playlist.trackCount ?? 0 }))
}

// Добавляет песни в выбранный плейлист (или создаёт новый приватный). Песни, которые в нём уже есть, пропускаются.
export async function addTracksToPlaylistByApi(
    target: PlaylistTarget,
    tracks: readonly PlaylistTrack[],
    onProgress: (done: number) => void,
    shouldStop: () => boolean,
): Promise<{ added: number; skipped: number; created: boolean; kind: number; title: string }> {
    const token = await resolveToken()
    const uid = await accountUid(token)
    const created = 'title' in target
    const kind = created
        ? (await api<PlaylistInfo>(token, 'POST', `/users/${uid}/playlists/create`, new URLSearchParams({ title: target.title, visibility: 'private' }).toString())).kind
        : target.kind
    const current = await api<{ title?: string; revision: number; trackCount: number; tracks?: Array<{ id: number | string }> }>(token, 'GET', `/users/${uid}/playlists/${kind}`)
    const have = new Set((current.tracks ?? []).map((track) => String(track.id)))
    const fresh = tracks.filter((track) => !have.has(track.id))
    let revision = current.revision
    let position = current.trackCount ?? have.size
    let added = 0

    dlog(`[HokenSync ПЛЕЙЛИСТ] плейлист ${created ? 'создан' : 'выбран'}, к добавлению ${fresh.length} из ${tracks.length}`)

    for (let from = 0; from < fresh.length; from += CHUNK) {
        if (shouldStop()) break

        const chunk = fresh.slice(from, from + CHUNK)
        const result = await api<{ revision?: number }>(token, 'POST', `/users/${uid}/playlists/${kind}/change-relative`, buildChangeBody(chunk, position, revision))

        revision = result?.revision ?? revision + 1
        position += chunk.length
        added += chunk.length
        onProgress(added)
    }

    return { added, skipped: tracks.length - fresh.length, created, kind, title: current.title ?? ('title' in target ? target.title : '') }
}
