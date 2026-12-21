// Боковая панель «Поток исполнителей»: всплывает справа над нижней панелью плеера, как меню Яндекс Музыки (например, качество звука).
// Открывается кнопкой в главном меню HokenSync (справа от «Мои тексты») и горячей клавишей (hotkeyStream), закрывается крестом, Esc,
// кликом мимо панели и той же кнопкой или клавишей. Сама форма (исполнители, порядок, запуск) — в ui/artist-stream.ts.
import { t } from '../i18n'
import { getHokenSettings } from '../hoken-settings'
import { mountArtistStream } from './artist-stream'

const PANEL_ID = 'hokensync-stream-panel'
const PLAYER_BAR = '[data-test-id="PLAYERBAR_DESKTOP"]'
// Кнопка в главном меню HokenSync: клик по ней не считается кликом «мимо» (иначе панель закрылась бы и тут же открылась снова).
export const STREAM_BUTTON_ATTRIBUTE = 'data-hokensync-stream'
const CLOSE_DELAY_MS = 220

// Значок «Потока исполнителей»: два человека. Тот же значок в кнопке главного меню (ui/menu.ts).
export const ICON_STREAM =
    '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="9" cy="8" r="3.2"/><path d="M3.2 19c.4-3.3 2.8-5.2 5.8-5.2s5.4 1.9 5.8 5.2"/><path d="M15.4 5.3a3.2 3.2 0 0 1 0 5.6M17.2 14.2c1.9.6 3.3 2.3 3.6 4.8"/></svg>'

let panel: HTMLElement | null = null
let unmountForm: (() => void) | null = null
let removeListeners: (() => void) | null = null
let closeTimer = 0

export function isStreamPanelOpen(): boolean {
    return Boolean(panel && panel.isConnected && !panel.classList.contains('is-closing'))
}

// Нижний край панели — над панелью плеера (с запасом 25px), чтобы не закрывать кнопки управления.
function place(element: HTMLElement): void {
    const bar = document.querySelector<HTMLElement>(PLAYER_BAR)
    const rect = bar?.getBoundingClientRect()
    const barTop = rect && rect.height > 0 ? rect.top : 0

    element.style.bottom = `${barTop > 120 ? Math.round(window.innerHeight - barTop + 25) : 27}px`
}

// Кнопка в меню подсвечена, пока панель открыта.
function setButtonActive(active: boolean): void {
    document.querySelectorAll(`[${STREAM_BUTTON_ATTRIBUTE}]`).forEach((button) => button.classList.toggle('is-active', active))
}

function buildPanel(onClose: () => void): { element: HTMLElement; body: HTMLElement } {
    const element = document.createElement('div')
    const header = document.createElement('div')
    const icon = document.createElement('div')
    const text = document.createElement('div')
    const title = document.createElement('div')
    const description = document.createElement('div')
    const close = document.createElement('button')
    const body = document.createElement('div')

    element.id = PANEL_ID
    element.setAttribute('role', 'dialog')
    element.setAttribute('aria-label', t('Поток исполнителей'))
    header.className = 'hs-sp-header'
    icon.className = 'hs-sp-icon'
    icon.innerHTML = ICON_STREAM
    text.className = 'hs-sp-text'
    title.className = 'hs-sp-title'
    title.textContent = t('Поток исполнителей')
    description.className = 'hs-sp-description'
    description.textContent = t('Выбери двух и больше исполнителей: будут играть только их песни.')
    close.type = 'button'
    close.className = 'hs-sp-close'
    close.textContent = '✕'
    close.setAttribute('aria-label', t('Закрыть'))
    close.addEventListener('click', onClose)
    body.className = 'hs-sp-body'
    text.append(title, description)
    header.append(icon, text, close)
    element.append(header, body)

    return { element, body }
}

export function openStreamPanel(): void {
    if (isStreamPanelOpen()) return

    // Прошлая панель ещё закрывается: убираем сразу.
    closeStreamPanel(true)

    const built = buildPanel(() => closeStreamPanel())

    panel = built.element
    place(panel)
    // Форма рисуется только на странице: сначала кладём панель в документ, потом наполняем.
    document.body.appendChild(panel)
    unmountForm = mountArtistStream(built.body)
    setButtonActive(true)

    // Появление: стартовое положение фиксируем до класса is-open, иначе переход не сыграет.
    void panel.offsetWidth
    panel.classList.add('is-open')

    const onKeyDown = (event: KeyboardEvent): void => {
        if (event.key === 'Escape') {
            event.stopPropagation()
            closeStreamPanel()
        }
    }
    const onPointerDown = (event: PointerEvent): void => {
        const target = event.target

        if (!(target instanceof Element)) return
        if (panel?.contains(target) || target.closest(`[${STREAM_BUTTON_ATTRIBUTE}]`)) return
        // Клики по нашим же окнам и подсказкам (например, подтверждения) панель не закрывают.
        if (target.closest('[id^="hokensync"]')) return

        closeStreamPanel()
    }
    const onResize = (): void => {
        if (panel) place(panel)
    }

    window.addEventListener('keydown', onKeyDown, true)
    document.addEventListener('pointerdown', onPointerDown, true)
    window.addEventListener('resize', onResize)

    removeListeners = () => {
        window.removeEventListener('keydown', onKeyDown, true)
        document.removeEventListener('pointerdown', onPointerDown, true)
        window.removeEventListener('resize', onResize)
    }
}

// immediate: убрать без анимации (выключение аддона, повторное открытие).
export function closeStreamPanel(immediate = false): void {
    removeListeners?.()
    removeListeners = null

    const element = panel

    if (!element) return

    window.clearTimeout(closeTimer)
    setButtonActive(false)
    unmountForm?.()
    unmountForm = null
    panel = null

    const remove = (): void => element.remove()

    if (immediate || getHokenSettings().animationsOff || !element.isConnected) {
        remove()
        return
    }

    element.classList.remove('is-open')
    element.classList.add('is-closing')
    closeTimer = window.setTimeout(remove, CLOSE_DELAY_MS)
}

export function toggleStreamPanel(): void {
    if (isStreamPanelOpen()) closeStreamPanel()
    else openStreamPanel()
}

export function disposeStreamPanel(): void {
    closeStreamPanel(true)
    document.querySelectorAll(`#${PANEL_ID}`).forEach((element) => element.remove())
}
