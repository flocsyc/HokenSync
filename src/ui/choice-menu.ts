import { hideTooltip } from './tooltip'
import { uiState } from './state'
import { tLabel } from '../i18n'

export interface ChoiceItem {
    label: string
    onPick: () => void
    // Заголовок группы вместо пункта.
    heading?: boolean
    // Тонкая линия перед пунктом.
    separator?: boolean
    // Пункт-действие без номера: цифрами не выбирается, вместо номера показывается badge (по умолчанию «+»).
    plain?: boolean
    badge?: string
    // Картинка вместо номера: содержимое svg (viewBox 0 0 24 24, линии). Такой пункт цифрой не выбирается.
    icon?: string
    // Опасное действие: подкрашено красным.
    danger?: boolean
}

let menu: HTMLDivElement | null = null
let cleanup: (() => void) | null = null
let openAnchor: HTMLElement | null = null
let pickable: ChoiceItem[] = []

export function isChoiceMenuOpen(): boolean {
    return menu !== null
}

// Выбор пункта цифрой 1–9. Пока меню открыто, цифры не доходят до текста; true — клавиша обработана.
export function pickChoiceByNumber(number: number): boolean {
    if (!menu) return false

    const item = pickable[number - 1]

    if (item) {
        closeChoiceMenu()
        item.onPick()
    }

    return true
}

// Закрывает меню; возвращает true, если оно было открыто (нужно, чтобы Esc закрывал сначала его).
export function closeChoiceMenu(): boolean {
    if (!menu) return false

    cleanup?.()
    cleanup = null

    openAnchor?.classList.remove('is-open')
    openAnchor = null
    pickable = []

    const element = menu
    menu = null

    element.classList.remove('hokensync-menu-visible')
    window.setTimeout(() => element.remove(), 140)

    return true
}

export function openChoiceMenu(anchor: HTMLElement, items: ChoiceItem[]): void {
    // Повторное нажатие на ту же кнопку закрывает меню.
    if (menu && openAnchor === anchor) {
        closeChoiceMenu()
        return
    }

    closeChoiceMenu()
    hideTooltip()

    const host = uiState.overlay

    if (!host) return

    const element = document.createElement('div')
    // Меню, где у пунктов есть значки, открывается с анимацией: пункты появляются по очереди.
    element.className = items.some((item) => item.icon) ? 'hokensync-menu hokensync-menu-fancy' : 'hokensync-menu'
    element.setAttribute('role', 'menu')

    let shown = 0

    for (const item of items) {
        if (item.separator) {
            const line = document.createElement('div')
            line.className = 'hokensync-menu-separator'
            element.appendChild(line)
        }

        if (item.heading) {
            const heading = document.createElement('div')
            heading.className = 'hokensync-menu-heading'
            heading.textContent = tLabel(item.label)
            element.appendChild(heading)
            continue
        }

        // Пункт со значком цифрой не выбирается: вместо номера у него картинка.
        if (!item.plain && !item.icon) pickable.push(item)

        const button = document.createElement('button')
        button.type = 'button'
        button.className = item.danger ? 'hokensync-menu-item danger' : 'hokensync-menu-item'
        button.setAttribute('role', 'menuitem')

        // Порядковый номер для задержки анимации появления.
        button.style.setProperty('--i', String(shown))
        shown += 1

        const number = document.createElement('span')

        if (item.icon) {
            number.className = 'hokensync-menu-num hokensync-menu-icon'
            number.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true">${item.icon}</svg>`
        } else {
            number.className = 'hokensync-menu-num'
            number.textContent = item.plain ? item.badge ?? '+' : String(pickable.length)
        }

        const label = document.createElement('span')
        label.textContent = tLabel(item.label)

        button.appendChild(number)
        button.appendChild(label)
        button.addEventListener('click', () => {
            closeChoiceMenu()
            item.onPick()
        })
        element.appendChild(button)
    }

    mountMenu(host, element, anchor)
}

// Ставит готовое меню рядом с кнопкой (над ней, а если места нет, под ней), показывает его и закрывает по клику мимо.
function mountMenu(host: HTMLElement, element: HTMLDivElement, anchor: HTMLElement): void {
    host.appendChild(element)

    const rect = anchor.getBoundingClientRect()
    const width = element.offsetWidth
    const height = element.offsetHeight

    let top = rect.top - height - 8
    let placement = 'top'

    if (top < 8) {
        top = rect.bottom + 8
        placement = 'bottom'
    }

    top = Math.max(8, Math.min(top, window.innerHeight - height - 8))

    const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8))

    element.dataset.placement = placement
    element.style.left = `${Math.round(left)}px`
    element.style.top = `${Math.round(top)}px`

    menu = element
    openAnchor = anchor
    anchor.classList.add('is-open')
    void element.offsetWidth
    element.classList.add('hokensync-menu-visible')

    const onPointerDown = (event: PointerEvent): void => {
        const target = event.target

        if (target instanceof Node && (element.contains(target) || anchor.contains(target))) return

        closeChoiceMenu()
    }

    window.addEventListener('pointerdown', onPointerDown, true)
    cleanup = () => window.removeEventListener('pointerdown', onPointerDown, true)
}
