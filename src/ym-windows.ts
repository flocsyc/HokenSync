// Окна Яндекс Музыки (настройки звука, информация о треке и т.д.).
// У ЯМ окно собрано из нескольких вложенных блоков с похожими классами (ModalDesktop_root, Modal_root,
// QualitySettingsModal_root…), и какой из них — видимая «коробка» окна, по классам угадать нельзя:
// внешний блок бывает растянут на весь экран (это подложка), а бывает самим окном.
// Поэтому смотрим на размеры: блок на весь экран помечаем как подложку (shell), первый блок поменьше —
// как само окно (box), всё, что внутри окна, — как вложенное (inner). CSS красит только box.
// Размечаем, только пока включено «Оформление HokenSync»: без него страница не сканируется на каждое изменение.

import { watchDesign } from './design'

const WINDOW_SELECTOR = [
    "[class*='Modal_root']",
    "[class*='ModalDesktop_root']",
    "[class*='Dialog_root']",
    "[class*='TrackModal_root']",
    "[class*='TrackLyricsModal_root']",
    "[class*='QualitySettingsModal_root']",
    "[class*='ReleaseNotesModal_root']",
    "[class*='TrailerModal_modalContent']",
].join(',')

const ATTR = 'data-hs-ymwin'
const SOLID_ATTR = 'data-hs-ymwin-solid'

// Размер берём без учёта transform: во время анимации появления ЯМ масштабирует окно,
// и по getBoundingClientRect оно сначала кажется маленьким — фон появлялся с опозданием.
function sizeOf(el: Element): { width: number; height: number } {
    if (el instanceof HTMLElement) return { width: el.offsetWidth, height: el.offsetHeight }

    const rect = el.getBoundingClientRect()

    return { width: rect.width, height: rect.height }
}

function coversScreen(rect: { width: number; height: number }): boolean {
    return rect.width >= window.innerWidth * 0.9 && rect.height >= window.innerHeight * 0.9
}

function isOurs(el: Element): boolean {
    return el.closest('[id^="hokensync"]') !== null || /Fullscreen/.test(String(el.className))
}

// Внутри подложки на весь экран ищем первый видимый блок поменьше — это и есть окно.
function findBoxInside(shell: Element): Element | null {
    let level: Element[] = Array.from(shell.children)

    for (let depth = 0; depth < 4 && level.length > 0; depth++) {
        const next: Element[] = []

        for (const child of level) {
            const rect = sizeOf(child)

            if (rect.width < 1 || rect.height < 1) continue
            if (!coversScreen(rect) && rect.width >= 200 && rect.height >= 80) return child

            next.push(...Array.from(child.children))
        }

        level = next
    }

    return null
}

function tag(el: Element, value: 'shell' | 'box' | 'inner'): void {
    if (el.getAttribute(ATTR) !== value) el.setAttribute(ATTR, value)
}

// Размытие под окном не работает, если у кого-то из родителей есть filter, backdrop-filter, mask или режим смешивания:
// тогда полупрозрачное окно стало бы нечитаемым, и мы делаем его плотным. Прозрачность (opacity) не смотрим:
// она меняется только на время анимации появления.
function blurBlocked(box: Element): boolean {
    for (let el = box.parentElement; el && el !== document.body; el = el.parentElement) {
        const style = getComputedStyle(el)

        if (style.filter !== 'none') return true
        if (style.backdropFilter && style.backdropFilter !== 'none') return true
        if (style.mixBlendMode !== 'normal') return true
        if (style.maskImage && style.maskImage !== 'none') return true
    }

    return false
}

function markSolid(box: Element): void {
    const solid = blurBlocked(box)

    if (solid !== box.hasAttribute(SOLID_ATTR)) box.toggleAttribute(SOLID_ATTR, solid)
}

function scan(): void {
    const found = Array.from(document.querySelectorAll(WINDOW_SELECTOR)).filter((el) => !isOurs(el))

    document.querySelectorAll(`[${ATTR}='box']`).forEach(markSolid)

    // Сверху вниз по дереву: родители раньше детей.
    for (const el of found) {
        if (el.parentElement?.closest(`[${ATTR}='box']`)) {
            tag(el, 'inner')
            continue
        }

        const rect = sizeOf(el)

        if (rect.width < 1 || rect.height < 1) continue

        if (coversScreen(rect)) {
            tag(el, 'shell')

            const box = findBoxInside(el)

            if (box && !box.hasAttribute(ATTR)) tag(box, 'box')
            continue
        }

        if (!el.parentElement?.closest(`[${ATTR}='box']`)) tag(el, 'box')
    }

    document.querySelectorAll(`[${ATTR}='box']`).forEach(markSolid)
}

export function startYandexWindows(): () => void {
    let frame = 0
    const timers = new Set<ReturnType<typeof setTimeout>>()

    const schedule = (): void => {
        if (frame) return

        frame = requestAnimationFrame(() => {
            frame = 0
            scan()
        })

        // Окно появляется с анимацией: перепроверяем размеры, когда она закончится.
        for (const delay of [150, 400]) {
            const timer = setTimeout(() => {
                timers.delete(timer)
                scan()
            }, delay)

            timers.add(timer)
        }
    }

    // Список очереди и другие длинные списки Яндекса добавляют и убирают строки постоянно: полный разбор страницы (scan) на каждую такую
    // строку тормозил интерфейс. Разбираем только когда добавилось само окно или что-то, внутри чего есть окно.
    const addsWindow = (node: Node): boolean => node instanceof Element && (node.matches(WINDOW_SELECTOR) || node.querySelector(WINDOW_SELECTOR) !== null)

    const observer = new MutationObserver((records) => {
        for (const record of records) {
            if (Array.from(record.addedNodes).some(addsWindow)) {
                scan()
                schedule()
                return
            }
        }
    })

    const stop = (): void => {
        observer.disconnect()
        window.removeEventListener('resize', schedule)
        if (frame) cancelAnimationFrame(frame)
        frame = 0
        timers.forEach(clearTimeout)
        timers.clear()
        document.querySelectorAll(`[${ATTR}]`).forEach((el) => {
            el.removeAttribute(ATTR)
            el.removeAttribute(SOLID_ATTR)
        })
    }

    const stopDesignWatch = watchDesign((on) => {
        if (!on) {
            stop()
            return
        }

        observer.observe(document.body, { childList: true, subtree: true })
        window.addEventListener('resize', schedule)
        scan()
    })

    return () => {
        stopDesignWatch()
        stop()
    }
}
