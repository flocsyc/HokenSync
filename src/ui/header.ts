import { isPlaying, type CurrentTrack } from '../pulsesync'
import { t } from '../i18n'
import { ICON_SHAPES } from './player-button'
import { DEFAULT_PALETTE, getCoverPalette, type Rgb } from './cover-palette'

// Шапка окна: слева логотип HokenSync, справа карточка песни (обложка, название, исполнитель).
// Обложка ещё и мягко подсвечивает шапку своими цветами.

// Значок тот же, что на кнопке открытия HokenSync в плеере (буквы H и S), только в своей плитке.
// id внутри значка меняем, чтобы они не пересекались с id кнопки в плеере.
const LOGO_MARK =
    '<span class="hokensync-logo-tile">' +
    '<svg class="hokensync-logo-mark" viewBox="0 0 24 24" aria-hidden="true" style="fill:none;stroke-width:2;stroke-linecap:round;stroke-linejoin:round">' +
    ICON_SHAPES.split('hokensync-hs-').join('hokensync-hd-') +
    '</svg></span>'

const NOTE_ICON =
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 18V6.5l10-2V16"/><circle cx="6.8" cy="18" r="2.4"/><circle cx="16.8" cy="16" r="2.4"/></svg>'

type HeaderParts = {
    header: HTMLElement
    card: HTMLElement
    cover: HTMLImageElement
    title: HTMLElement
    artist: HTMLElement
}

let parts: HeaderParts | null = null
let playingTimer = 0

function makeLogo(): HTMLElement {
    const logo = document.createElement('div')
    logo.id = 'hokensync-title'
    logo.setAttribute('aria-label', 'HokenSync')
    logo.innerHTML = `${LOGO_MARK}<span class="hokensync-logo-text">Hoken<span class="hokensync-logo-sync">Sync</span></span>`

    return logo
}

// Градиент шапки из трёх основных цветов обложки. Цвета плавно перетекают при смене песни.
function applyPalette(header: HTMLElement, palette: Rgb[]): void {
    palette.forEach(([r, g, b], index) => header.style.setProperty(`--hs-cover-${index + 1}`, `rgb(${r} ${g} ${b})`))
}

function setCover(track: CurrentTrack): void {
    if (!parts) return

    const { header, card, cover } = parts
    const url = track.coverUrl ?? ''

    card.classList.toggle('hokensync-now-no-cover', !url)
    cover.onerror = () => card.classList.add('hokensync-now-no-cover')

    if (!url) {
        cover.removeAttribute('src')
        applyPalette(header, DEFAULT_PALETTE)
        return
    }

    cover.src = url

    void getCoverPalette(url).then((palette) => {
        // Пока читали обложку, могла включиться другая песня.
        if (parts?.header === header && cover.getAttribute('src') === url) applyPalette(header, palette)
    })
}

// Обновляет карточку песни: при открытии окна и когда в плеере включилась другая песня.
export function updateHeaderTrack(track: CurrentTrack, animate = true): void {
    // Окно уже закрыто: обновлять нечего. При создании шапки карточка ещё не в документе, но заполнить её уже можно.
    if (!parts || (animate && !parts.card.isConnected)) return

    const { card, title, artist } = parts
    const fill = (): void => {
        title.textContent = track.title || t('Без названия')
        artist.textContent = track.artist || t('Неизвестный исполнитель')
        card.title = `${track.artist || t('Неизвестный исполнитель')} — ${track.title}`
        setCover(track)
    }

    if (!animate || document.documentElement.getAttribute('data-hokensync-anim') === 'off') {
        fill()
        return
    }

    // Смена песни: старая карточка уезжает вверх, новая приходит снизу.
    card.classList.remove('hokensync-now-swap')
    void card.offsetWidth
    card.classList.add('hokensync-now-swap')
    window.setTimeout(fill, 160)
}

function watchPlayback(card: HTMLElement): void {
    window.clearInterval(playingTimer)

    const tick = (): void => {
        if (!card.isConnected) {
            window.clearInterval(playingTimer)
            return
        }

        card.classList.toggle('hokensync-now-playing', isPlaying())
    }

    tick()
    playingTimer = window.setInterval(tick, 600)
}

export function createHeader(track: CurrentTrack, closeButton: HTMLElement): HTMLElement {
    const header = document.createElement('div')
    header.id = 'hokensync-header'

    // Градиент из цветов обложки: отдельный слой, чтобы плавно гаснуть книзу и сливаться с меню.
    const glow = document.createElement('div')
    glow.className = 'hokensync-header-glow'
    glow.setAttribute('aria-hidden', 'true')
    applyPalette(header, DEFAULT_PALETTE)

    const copy = document.createElement('div')
    copy.id = 'hokensync-header-copy'
    copy.appendChild(makeLogo())

    // Карточка песни.
    const card = document.createElement('div')
    card.className = 'hokensync-now'

    const coverBox = document.createElement('div')
    coverBox.className = 'hokensync-now-cover'

    const cover = document.createElement('img')
    cover.alt = ''
    cover.decoding = 'async'

    const fallback = document.createElement('span')
    fallback.className = 'hokensync-now-cover-fallback'
    fallback.innerHTML = NOTE_ICON

    // Три полоски-эквалайзер поверх обложки: прыгают, пока играет музыка.
    const bars = document.createElement('span')
    bars.className = 'hokensync-now-bars'
    bars.innerHTML = '<i></i><i></i><i></i>'

    coverBox.appendChild(fallback)
    coverBox.appendChild(cover)
    coverBox.appendChild(bars)

    const text = document.createElement('div')
    text.className = 'hokensync-now-text'

    const title = document.createElement('div')
    title.className = 'hokensync-now-title'

    // Старый id оставлен: на него могут ссылаться стили и другие части аддона.
    const artist = document.createElement('div')
    artist.id = 'hokensync-subtitle'
    artist.className = 'hokensync-now-artist'

    text.appendChild(title)
    text.appendChild(artist)
    card.appendChild(coverBox)
    card.appendChild(text)

    const actions = document.createElement('div')
    actions.id = 'hokensync-header-actions'
    actions.appendChild(closeButton)

    header.appendChild(glow)
    header.appendChild(copy)
    header.appendChild(card)
    header.appendChild(actions)

    parts = { header, card, cover, title, artist }
    updateHeaderTrack(track, false)
    watchPlayback(card)

    return header
}
