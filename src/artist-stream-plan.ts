// Чистая логика «потока исполнителей»: порядок песен и разбор ответов Яндекс Музыки. Без обращений к плееру, поэтому проверяется тестами.

export type StreamMode = 'alternate' | 'mix'

export interface ArtistTrackList {
    artistId: string
    ids: readonly string[]
}

export interface StreamArtist {
    id: string
    name: string
    // Адрес аватарки исполнителя (если Яндекс её отдал), для подсказок и результатов поиска.
    image?: string
}

export type Random = () => number

// Перемешивание Фишера — Йетса: возвращает новый массив.
export function shuffled<T>(items: readonly T[], random: Random = Math.random): T[] {
    const result = [...items]

    for (let index = result.length - 1; index > 0; index -= 1) {
        const other = Math.floor(random() * (index + 1))
        const keep = result[index]!

        result[index] = result[other]!
        result[other] = keep
    }

    return result
}

export interface StreamPlan {
    // Следующая песня потока; null — играть нечего (у всех исполнителей пусто).
    next: () => string | null
}

// Очередь, из которой игрок берёт песни по одной. Список песен каждого исполнителя перемешивается, песня, которая есть у
// нескольких исполнителей (совместный трек), попадает только к первому. Когда песни исполнителя заканчиваются, его список
// перемешивается заново, так что поток не кончается и не стоит на одном исполнителе.
//  - alternate: исполнители идут строго по очереди (A, B, A, B…);
//  - mix: все песни вместе, в случайном порядке.
// exclude — песни, которые уже играли или стоят в очереди (после перезапуска): в первом круге они пропускаются.
export function createStreamPlan(
    lists: readonly ArtistTrackList[],
    mode: StreamMode,
    random: Random = Math.random,
    exclude: ReadonlySet<string> = new Set(),
): StreamPlan {
    const seen = new Set<string>()
    const pools: string[][] = []

    for (const list of lists) {
        const own: string[] = []

        for (const id of list.ids) {
            if (!id || seen.has(id)) continue

            seen.add(id)
            own.push(id)
        }

        pools.push(own)
    }

    // В режиме mix все песни собираются в один общий пул.
    const sources = mode === 'mix' ? [pools.flat()] : pools
    const queues = sources.map((pool) => shuffled(pool.filter((id) => !exclude.has(id)), random))
    let turn = 0
    let last = ''

    const take = (index: number): string | null => {
        const source = sources[index]!

        if (!source.length) return null

        if (!queues[index]!.length) {
            queues[index] = shuffled(source, random)

            // После перемешивания первой не должна оказаться песня, которая только что играла.
            const queue = queues[index]!

            if (queue.length > 1 && queue[queue.length - 1] === last) {
                const swap = Math.floor(random() * (queue.length - 1))

                ;[queue[queue.length - 1], queue[swap]] = [queue[swap]!, queue[queue.length - 1]!]
            }
        }

        return queues[index]!.pop() ?? null
    }

    return {
        next() {
            for (let tried = 0; tried < sources.length; tried += 1) {
                const index = turn % sources.length

                turn += 1

                const id = take(index)

                if (id) {
                    last = id

                    return id
                }
            }

            return null
        },
    }
}

// Порядок песен для плейлиста: каждая песня один раз (совместная песня у первого исполнителя). По очереди: по одной песне от каждого
// исполнителя по кругу, пока у кого-то остаются песни; вперемешку: все песни вместе в случайном порядке.
export function createPlaylistOrder(lists: readonly ArtistTrackList[], mode: StreamMode, random: Random = Math.random): string[] {
    const seen = new Set<string>()
    const pools: string[][] = []

    for (const list of lists) {
        const own: string[] = []

        for (const id of list.ids) {
            if (!id || seen.has(id)) continue

            seen.add(id)
            own.push(id)
        }

        pools.push(shuffled(own, random))
    }

    if (mode === 'mix') return shuffled(pools.flat(), random)

    const result: string[] = []
    const longest = Math.max(0, ...pools.map((pool) => pool.length))

    for (let round = 0; round < longest; round += 1) {
        for (const pool of pools) if (round < pool.length) result.push(pool[round]!)
    }

    return result
}

// Ответ getArtistTrackIds: массив id (строки или числа). На всякий случай принимаем и объект с массивом внутри.
export function parseTrackIds(response: unknown): string[] {
    const list = Array.isArray(response)
        ? response
        : isRecord(response)
          ? (['trackIds', 'ids', 'tracks'] as const).map((key) => response[key]).find(Array.isArray) ?? []
          : []

    const ids: string[] = []

    for (const item of list as unknown[]) {
        if (typeof item === 'string' && item) ids.push(item)
        else if (typeof item === 'number' && Number.isFinite(item)) ids.push(String(item))
        else if (isRecord(item) && (typeof item.id === 'string' || typeof item.id === 'number')) ids.push(String(item.id))
    }

    return ids
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

// Размер аватарки, которую просим у Яндекса: хватает для кружка в 26-30 px и на экранах с повышенной плотностью.
const AVATAR_SIZE = '100x100'

// Адрес картинки в ответах Яндекса пишется без протокола и с «%%» вместо размера: avatars.yandex.net/get-music-content/…/%%.
function toImageUrl(raw: string): string | undefined {
    let url = raw.trim().replace('%%', AVATAR_SIZE)

    if (!url) return undefined
    if (url.startsWith('//')) url = `https:${url}`
    else if (!/^[a-z][a-z0-9+.-]*:/i.test(url)) url = `https://${url}`

    // Картинки берём только по https: чужие схемы (data:, javascript:) в страницу не пускаем.
    return /^https:\/\//i.test(url) ? url : undefined
}

// Аватарка исполнителя из объекта ответа. Формат ответа в документации SDK не описан, поэтому смотрим на привычные поля Яндекса:
// cover.uri, ogImage, image (строка или объект с uri / url), avatar, coverUri, imageUrl.
export function artistImage(value: unknown): string | undefined {
    if (!isRecord(value)) return undefined

    const nested = (field: unknown): unknown => (isRecord(field) ? (field.uri ?? field.url) : field)
    const candidates: unknown[] = [nested(value.cover), value.ogImage, nested(value.image), nested(value.avatar), value.coverUri, value.imageUrl]

    for (const candidate of candidates) {
        if (typeof candidate === 'string') {
            const url = toImageUrl(candidate)

            if (url) return url
        }
    }

    return undefined
}

function asArtist(value: unknown): StreamArtist | null {
    if (!isRecord(value)) return null
    if (typeof value.id !== 'string' && typeof value.id !== 'number') return null
    if (typeof value.name !== 'string' || !value.name.trim()) return null

    const image = artistImage(value)

    return image ? { id: String(value.id), name: value.name.trim(), image } : { id: String(value.id), name: value.name.trim() }
}

// Исполнители из ответа поиска. Формат ответа в документации SDK не описан, поэтому берём всё, что похоже на исполнителя:
// объект с type = artist (сам или в поле artist) и объекты из полей artists / artist на верхних уровнях ответа.
export function extractArtists(response: unknown, limit = 8): StreamArtist[] {
    const found = new Map<string, StreamArtist>()

    const add = (value: unknown): void => {
        const artist = asArtist(value)

        if (artist && !found.has(artist.id) && found.size < limit) found.set(artist.id, artist)
    }

    const visit = (value: unknown, depth: number): void => {
        if (depth > 4 || found.size >= limit) return

        if (Array.isArray(value)) {
            for (const item of value) visit(item, depth + 1)

            return
        }

        if (!isRecord(value)) return

        if (value.type === 'artist') add(isRecord(value.artist) ? value.artist : value)

        if (isRecord(value.artist)) add(value.artist)

        for (const [key, child] of Object.entries(value)) {
            // Поле artists у трека — это его исполнители; на верхних уровнях ответа это список найденных.
            if (key === 'artists' && depth <= 2) {
                const items = Array.isArray(child) ? child : isRecord(child) && Array.isArray(child.items) ? child.items : isRecord(child) && Array.isArray(child.results) ? child.results : []

                for (const item of items) add(item)
            }

            visit(child, depth + 1)
        }
    }

    visit(response, 0)

    return [...found.values()]
}
