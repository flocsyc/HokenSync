import { t } from '../i18n'
import { uiState } from './state'
import { closeChoiceMenu } from './choice-menu'
import { getHokenSettings } from '../hoken-settings'

const scrollbarHideTimers = new WeakMap<HTMLElement, number>()

export function revealScrollbar(target: EventTarget | null): void {
    if (!(target instanceof HTMLElement)) {
        return
    }

    if (
        !target.matches(
            '#hokensync-textarea, #hokensync-preview, #hokensync-resync-list, #hokensync-saved-lyrics-list',
        )
    ) {
        return
    }

    target.classList.remove('hokensync-scroll-hiding')
    target.classList.add('hokensync-scroll-visible')

    const oldTimer = scrollbarHideTimers.get(target)

    if (oldTimer !== undefined) {
        window.clearTimeout(oldTimer)
    }

    const timer = window.setTimeout(() => {
        target.classList.remove('hokensync-scroll-visible')
        target.classList.add('hokensync-scroll-hiding')

        const hideTimer = window.setTimeout(() => {
            target.classList.remove('hokensync-scroll-hiding')
            scrollbarHideTimers.delete(target)
        }, 300)

        scrollbarHideTimers.set(target, hideTimer)
    }, 700)

    scrollbarHideTimers.set(target, timer)
}

export function stopLyricsMenuWatch(): void {
    if (uiState.lyricsMenuWatchTimer !== null) {
        window.clearInterval(uiState.lyricsMenuWatchTimer)
        uiState.lyricsMenuWatchTimer = null
    }
}

export function createButton(
    text: string,
    onClick: () => void,
    className = '',
): HTMLButtonElement {
    const button = document.createElement('button')
    button.className = `hokensync-btn ${className}`.trim()
    button.type = 'button'
    // Подписи кнопок — ключи перевода (русский текст). Уже переведённая строка в словаре не найдётся и останется как есть.
    button.textContent = t(text)
    button.addEventListener('click', onClick)
    return button
}

export function setContent(): void {
    closeChoiceMenu()

    // Широкое окно только у общего редактора (word-sync-screen добавляет класс после этого вызова).
    document.getElementById('hokensync-window')?.classList.remove('hokensync-wide')

    if (uiState.content) {
        uiState.content.innerHTML = ''
        uiState.content.classList.remove('hokensync-no-enter')
    }

    document
        .getElementById('hokensync-cache-clear-btn')
        ?.remove()
}

export function setStatus(
    text: string,
    type: 'normal' | 'success' | 'error' = 'normal',
): HTMLDivElement {
    const status = document.createElement('div')
    status.id = 'hokensync-status'
    status.textContent = text

    if (type === 'success') {
        status.classList.add('hokensync-status-success')
    }

    if (type === 'error') {
        status.classList.add('hokensync-status-error')
    }

    return status
}

// Плавная прокрутка колесом: колесо задаёт цель, список догоняет её с мягким замедлением.
const SMOOTH_SCROLL_SELECTOR =
    '#hokensync-textarea, #hokensync-preview, #hokensync-resync-list, #hokensync-saved-lyrics-list'

// Чем больше число, тем быстрее список догоняет цель (10 — мягко, 18 — резко).
const SMOOTH_SCROLL_SPEED = 10

interface SmoothScrollState {
    target: number
    expected: number
    frame: number
    last: number
}

const smoothScrollStates = new WeakMap<HTMLElement, SmoothScrollState>()

function scrollSmoothly(element: HTMLElement, delta: number): void {
    const max = Math.max(0, element.scrollHeight - element.clientHeight)

    if (getHokenSettings().animationsOff || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
        element.scrollTop = Math.max(0, Math.min(max, element.scrollTop + delta))
        return
    }

    let state = smoothScrollStates.get(element)

    // Анимация идёт: продолжаем от прежней цели, иначе от текущего положения.
    const base = state && state.frame ? state.target : element.scrollTop
    const target = Math.max(0, Math.min(max, base + delta))

    if (!state) {
        state = { target, expected: element.scrollTop, frame: 0, last: 0 }
        smoothScrollStates.set(element, state)
    }

    state.target = target

    if (state.frame) return

    const current = state

    current.expected = element.scrollTop
    current.last = performance.now()

    const step = (now: number): void => {
        // Окно закрыли или список заменили.
        if (!element.isConnected) {
            current.frame = 0
            return
        }

        // Прокрутили чем-то другим (полоса, клавиатура, код): не спорим с этим.
        if (Math.abs(element.scrollTop - current.expected) > 2) {
            current.frame = 0
            return
        }

        const seconds = Math.min(0.05, (now - current.last) / 1000)

        current.last = now

        const distance = current.target - element.scrollTop

        if (Math.abs(distance) < 0.6) {
            element.scrollTop = current.target
            current.frame = 0
            return
        }

        const move = distance * (1 - Math.exp(-SMOOTH_SCROLL_SPEED * seconds))

        element.scrollTop += Math.abs(move) < 1 ? Math.sign(distance) : move
        current.expected = element.scrollTop
        current.frame = window.requestAnimationFrame(step)
    }

    current.frame = window.requestAnimationFrame(step)
}

// Один обработчик на всё окно: срабатывает над полем ввода и списками из SMOOTH_SCROLL_SELECTOR.
export function installSmoothWheel(root: HTMLElement): void {
    root.addEventListener(
        'wheel',
        (event) => {
            const target = event.target instanceof Element ? event.target.closest<HTMLElement>(SMOOTH_SCROLL_SELECTOR) : null

            if (!target || event.ctrlKey || event.shiftKey || event.deltaY === 0) return

            // Строки и страницы переводим в пиксели.
            const delta =
                event.deltaMode === 1 ? event.deltaY * 16 : event.deltaMode === 2 ? event.deltaY * target.clientHeight : event.deltaY

            // Прокруткой занимаемся сами: обычную отменяем, наружу (в страницу под окном) колесо не пускаем.
            event.preventDefault()
            event.stopPropagation()

            revealScrollbar(target)
            scrollSmoothly(target, delta)
        },
        { capture: true, passive: false },
    )
}
// Значок + подпись. Разметка (innerHTML) — только для своих SVG-констант; текст всегда идёт через textContent,
// чтобы название песни или перевод никогда не разбирались как HTML.
export function setIconLabel(element: HTMLElement, icon: string, label: string, labelClass = ''): void {
    element.innerHTML = icon

    const span = document.createElement('span')
    if (labelClass) span.className = labelClass
    span.textContent = label
    element.appendChild(span)
}
