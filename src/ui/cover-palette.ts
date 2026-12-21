// Три основных цвета обложки для градиента шапки.
// Обложку уменьшаем до 32×32, раскладываем пиксели по корзинам похожих цветов и берём самые заметные:
// частые и насыщенные. Цвета потом подгоняем под тёмное окно, чтобы градиент не был ни грязным, ни кислотным.

export type Rgb = [number, number, number]

// Запасные цвета HokenSync: если обложки нет или её не удалось прочитать.
export const DEFAULT_PALETTE: Rgb[] = [
    [154, 110, 255],
    [96, 120, 255],
    [209, 124, 255],
]

const cache = new Map<string, Rgb[]>()

function rgbToHsl([r, g, b]: Rgb): [number, number, number] {
    const rn = r / 255
    const gn = g / 255
    const bn = b / 255
    const max = Math.max(rn, gn, bn)
    const min = Math.min(rn, gn, bn)
    const l = (max + min) / 2
    const d = max - min

    if (!d) return [0, 0, l]

    const s = d / (1 - Math.abs(2 * l - 1))
    let h = max === rn ? ((gn - bn) / d) % 6 : max === gn ? (bn - rn) / d + 2 : (rn - gn) / d + 4

    h *= 60
    if (h < 0) h += 360

    return [h, s, l]
}

function hslToRgb(h: number, s: number, l: number): Rgb {
    const c = (1 - Math.abs(2 * l - 1)) * s
    const x = c * (1 - Math.abs(((h / 60) % 2) - 1))
    const m = l - c / 2
    const [r, g, b] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x]

    return [Math.round((r + m) * 255), Math.round((g + m) * 255), Math.round((b + m) * 255)]
}

// Подгонка под тёмное окно: светлоту держим в середине, серым цветам оставляем немного цвета.
function tune(color: Rgb): Rgb {
    const [h, s, l] = rgbToHsl(color)

    return hslToRgb(h, s < 0.12 ? s : Math.min(0.9, Math.max(0.45, s * 1.15)), Math.min(0.62, Math.max(0.38, l)))
}

function distance(a: Rgb, b: Rgb): number {
    return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])
}

function extract(image: HTMLImageElement): Rgb[] | null {
    const size = 32
    const canvas = document.createElement('canvas')

    canvas.width = size
    canvas.height = size

    const context = canvas.getContext('2d', { willReadFrequently: true })

    if (!context) return null

    context.drawImage(image, 0, 0, size, size)

    // Если сервер обложек не разрешил чтение пикселей, здесь будет ошибка: тогда остаются запасные цвета.
    const data = context.getImageData(0, 0, size, size).data
    const buckets = new Map<number, { sum: Rgb; count: number; score: number }>()

    for (let i = 0; i < data.length; i += 4) {
        if (data[i + 3] < 200) continue

        const color: Rgb = [data[i], data[i + 1], data[i + 2]]
        const [, s, l] = rgbToHsl(color)

        // Почти чёрное и почти белое для градиента бесполезно.
        if (l < 0.08 || l > 0.94) continue

        const key = ((color[0] >> 4) << 8) | ((color[1] >> 4) << 4) | (color[2] >> 4)
        const bucket = buckets.get(key) ?? { sum: [0, 0, 0], count: 0, score: 0 }

        bucket.sum[0] += color[0]
        bucket.sum[1] += color[1]
        bucket.sum[2] += color[2]
        bucket.count += 1
        // Насыщенные цвета важнее: иначе на тёмных обложках побеждал бы серый фон.
        bucket.score += 0.35 + s
        buckets.set(key, bucket)
    }

    const ranked = Array.from(buckets.values())
        .sort((a, b) => b.score - a.score)
        .map((bucket) => bucket.sum.map((value) => value / bucket.count) as Rgb)

    const picked: Rgb[] = []

    // Берём заметно разные цвета; если обложка почти одноцветная, ослабляем требование.
    for (const minDistance of [70, 40, 0]) {
        for (const color of ranked) {
            if (picked.length >= 3) break
            if (picked.every((other) => distance(other, color) >= minDistance)) picked.push(color)
        }

        if (picked.length >= 3) break
    }

    if (!picked.length) return null

    while (picked.length < 3) picked.push(picked[picked.length - 1])

    return picked.map(tune)
}

export function getCoverPalette(url: string): Promise<Rgb[]> {
    const cached = cache.get(url)

    if (cached) return Promise.resolve(cached)

    return new Promise((resolve) => {
        const image = new Image()

        image.crossOrigin = 'anonymous'
        image.decoding = 'async'
        image.onload = () => {
            try {
                const palette = extract(image) ?? DEFAULT_PALETTE

                cache.set(url, palette)
                resolve(palette)
            } catch {
                resolve(DEFAULT_PALETTE)
            }
        }
        image.onerror = () => resolve(DEFAULT_PALETTE)
        image.src = url
    })
}

// Цвет значка (тёмный или белый) на фоне цвета обложки. Белый оставляем на всём, кроме действительно светлых цветов:
// по формуле контраста (WCAG) тёмный значок «выигрывал» уже на средних цветах, а белый на них смотрится лучше.
const DARK_ON_LIGHT = '#14141a'
const LIGHT_BACKGROUND_LUMINANCE = 0.36

export function readableOn(color: Rgb): string {
    const [r, g, b] = color.map((value) => {
        const channel = value / 255

        return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
    }) as Rgb
    const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b

    return luminance > LIGHT_BACKGROUND_LUMINANCE ? DARK_ON_LIGHT : '#ffffff'
}
