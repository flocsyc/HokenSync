import { dlog, dwarn } from './log'
import { getCurrentTrack, onHostPlayerChange } from './pulsesync'
import { getCoverPalette, readableOn } from './ui/cover-palette'

// Фон из обложки: под интерфейсом Яндекс Музыки лежит размытая обложка текущего трека.
// Слой создаётся всегда, а виден только при включённом «Фон из обложки» (атрибут data-hokensync-cover на <html>,
// см. hoken-settings.ts и styles/05-cover-lyrics-theme.css). Смена обложки плавная: два слоя, один проявляется, другой гаснет.

const LAYER_ID = 'hokensync-cover-bg'
const VISIBLE_CLASS = 'hokensync-cover-visible'
// После смены трека обложка в API может появиться чуть позже самого события: ждём её на следующих событиях плеера.
const MAX_RETRY_EVENTS = 30

let currentUrl: string | null = null
let colorsUrl: string | null = null

// Три цвета обложки на <html>: из них градиент шкалы воспроизведения и громкости (styles/04-settings-glass.css).
// Считаем при каждой смене трека, даже если фон из обложки выключен.
function refreshColors(): void {
    const url = getCurrentTrack()?.coverUrl

    if (!url || url === colorsUrl) return

    colorsUrl = url
    void getCoverPalette(url).then((palette) => {
        if (colorsUrl !== url) return

        palette.forEach(([r, g, b], index) => document.documentElement.style.setProperty(`--hs-cover-${index + 1}`, `rgb(${r} ${g} ${b})`))
        // Цвет значка на кнопке воспроизведения в полноэкранном плеере (кнопка красится первым цветом обложки).
        document.documentElement.style.setProperty('--hs-cover-on-1', readableOn(palette[0]))
    })
}
let loadToken = 0
let activeSlot = 0

function isEnabled(): boolean {
    return document.documentElement.getAttribute('data-hokensync-cover') === 'on'
}

// Фон почти не размыт (как в ChromaSync), поэтому берём обложку покрупнее — иначе на весь экран видны пиксели.
function toBackgroundUrl(url: string): string {
    return url.replace(/\d+x\d+(?=[^/]*$)/, '1000x1000')
}

export function startCoverBackground(): () => void {
    document.getElementById(LAYER_ID)?.remove()

    const layer = document.createElement('div')
    const slots = [document.createElement('div'), document.createElement('div')]

    layer.id = LAYER_ID

    for (const slot of slots) {
        slot.className = 'hokensync-cover-slot'
        layer.append(slot)
    }

    ;(document.body ?? document.documentElement).append(layer)

    function applyCover(url: string): void {
        const token = ++loadToken
        const image = new Image()

        image.onload = () => {
            // Пока грузилась эта картинка, трек успел смениться — она уже не нужна.
            if (token !== loadToken) return

            const next = activeSlot === 0 ? 1 : 0

            slots[next].style.backgroundImage = `url("${url.replace(/"/g, '%22')}")`
            // Та же обложка — фоном полноэкранного плеера (styles/05-cover-lyrics-theme.css).
            document.documentElement.style.setProperty('--hs-cover-art', `url("${toBackgroundUrl(url).replace(/"/g, '%22')}")`)
            slots[next].classList.add(VISIBLE_CLASS)
            slots[activeSlot].classList.remove(VISIBLE_CLASS)
            activeSlot = next
            currentUrl = url
        }

        image.onerror = () => {
            if (token === loadToken) dlog('[HokenSync] Не удалось загрузить обложку для фона')
        }

        image.src = toBackgroundUrl(url)
    }

    let retriesLeft = 0

    function refreshCover(): void {
        if (!isEnabled()) return

        const url = getCurrentTrack()?.coverUrl

        if (!url || url === currentUrl) return

        retriesLeft = 0
        applyCover(url)
    }

    let lastTrackId = ''

    const unsubscribe = subscribe((trackId) => {
        refreshColors()

        if (trackId !== lastTrackId) {
            lastTrackId = trackId
            retriesLeft = MAX_RETRY_EVENTS
        }

        if (retriesLeft > 0) {
            retriesLeft--
            refreshCover()
        }
    })

    // Настройку включили уже после запуска — подставляем обложку сразу.
    const observer = new MutationObserver(refreshCover)

    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-hokensync-cover'] })
    refreshCover()
    refreshColors()

    return () => {
        loadToken++
        observer.disconnect()
        unsubscribe?.()
        layer.remove()
        document.documentElement.style.removeProperty('--hs-cover-art')
        for (const index of [1, 2, 3]) document.documentElement.style.removeProperty(`--hs-cover-${index}`)
        document.documentElement.style.removeProperty('--hs-cover-on-1')
        colorsUrl = null
        currentUrl = null
    }
}

// Подписка на смену трека: события состояния плеера PulseSync (SDK).
function subscribe(onSnapshot: (trackId: string) => void): (() => void) | null {
    try {
        const stopHost = onHostPlayerChange((snapshot) => onSnapshot(String(snapshot.track?.id ?? '')))

        if (stopHost) return stopHost

        dlog('[HokenSync] Фон из обложки: не нашлось способа узнать о смене трека')
    } catch (error) {
        dwarn('[HokenSync] Фон из обложки: не удалось подписаться на смену трека:', error)
    }

    return null
}
