// Меню выбора устройства (куда играет музыка): у него свои классы, и по классам в CSS оно не ловилось.
// Теперь ищем его по содержимому: новое всплывающее окно со словами про устройства. У него и у его
// вложенных слоёв с размытием ставим отметку data-hokensync-devices, а CSS (styles/04-settings-glass.css, раздел 14-ym-glass) сильно ослабляет размытие.
// Анимацию и прозрачность меню не трогаем. Отметки нужны только стеклу для окон ЯМ, поэтому
// с выключенным «Оформление HokenSync» меню не ищем.

import { watchDesign } from './design'

const ATTR = 'data-hokensync-devices'
const WORDS = /устройств|динамик|наушник|колонк|станци|bluetooth|device|speaker|output/i
const POPUP =
    "[role='menu'], [role='dialog'], [role='listbox'], [class*='Popover' i], [class*='ContextMenu' i], [class*='Dropdown' i], [class*='Device' i], [data-test-id*='DEVICE' i]"

function hasBlur(el: Element): boolean {
    const style = getComputedStyle(el)
    const value = style.backdropFilter || (style as unknown as { webkitBackdropFilter?: string }).webkitBackdropFilter || ''

    return value !== '' && value !== 'none'
}

function mark(popup: Element): void {
    if (popup.closest('[id^="hokensync"]')) return
    if (!WORDS.test(popup.textContent ?? '') && !popup.matches("[class*='Device' i], [data-test-id*='DEVICE' i]")) return

    // Размытие может быть на самом окне, на обёртке снаружи или на подложке внутри.
    const layers: Element[] = [popup]
    let parent = popup.parentElement

    for (let depth = 0; parent && parent !== document.body && depth < 3; depth++, parent = parent.parentElement) layers.push(parent)
    layers.push(...Array.from(popup.querySelectorAll('*')).slice(0, 200))

    for (const layer of layers) {
        if (layer.hasAttribute(ATTR)) continue
        if (layer === popup || hasBlur(layer)) layer.setAttribute(ATTR, hasBlur(layer) ? 'blur' : 'root')
    }
}

function inspect(node: Node): void {
    if (!(node instanceof Element)) return

    if (node.matches(POPUP)) mark(node)
    for (const popup of Array.from(node.querySelectorAll(POPUP)).slice(0, 20)) mark(popup)
}

export function startDeviceMenu(): () => void {
    const observer = new MutationObserver((records) => {
        for (const record of records) {
            for (const node of Array.from(record.addedNodes)) inspect(node)
        }
    })

    const clear = (): void => {
        for (const el of Array.from(document.querySelectorAll(`[${ATTR}]`))) el.removeAttribute(ATTR)
    }

    const stopDesignWatch = watchDesign((on) => {
        if (on) {
            observer.observe(document.body ?? document.documentElement, { childList: true, subtree: true })
            return
        }

        observer.disconnect()
        clear()
    })

    return () => {
        stopDesignWatch()
        observer.disconnect()
        clear()
    }
}
