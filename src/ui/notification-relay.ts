// Уведомления Яндекс Музыки («добавлено в Мне нравится», «убрано из очереди» и т.п.) показываются в своём слое Toastify.
// Над полноэкранным плеером этот слой лежит внутри окна трека (слой 400), а страница текста выше (401); в обычном режиме
// при включённой теме блок страницы изолирован. В обоих случаях уведомление оказывается под страницей текста и его не видно.
//
// Здесь следим за появлением уведомлений и, если страница его закрывает, показываем копию поверх страницы. Копия не
// проигрывает свою анимацию, а каждый кадр повторяет положение и прозрачность настоящего уведомления (оно продолжает
// двигаться под страницей по правилам Яндекса), поэтому выглядит и двигается так же, как родное.
const TOAST_SELECTOR = '.Toastify__toast'
const SHOWN_MAX_MS = 10_000
// Если за это время уведомление так и не оказалось в окне, показываем копию как есть.
const DECIDE_MAX_MS = 1200

// Копия стоит выше настоящего уведомления: родное лежит у самого края окна, а над страницей текста нужен запас.
const RAISE_PX = 10

interface Mirror {
    toast: HTMLElement
    clone: HTMLElement
    startedAt: number
    decided: boolean
}

export function startNotificationRelay(root: HTMLElement): () => void {
    const layer = document.createElement('div')
    const mirrors = new Map<Element, Mirror>()
    const ignored = new WeakSet<Element>()
    let frame = 0

    layer.className = 'hs-lv-toasts'
    root.append(layer)

    // Видно ли уведомление само: берём точку внутри него, которая лежит в окне, и смотрим, что сверху. Пока оно ещё
    // целиком за краем окна (въезжает), решить нельзя — null.
    const isVisibleNatively = (toast: HTMLElement): boolean | null => {
        const rect = toast.getBoundingClientRect()

        if (rect.width < 20 || rect.height < 10) return null

        const top = Math.max(rect.top, 0)
        const bottom = Math.min(rect.bottom, window.innerHeight)

        if (bottom - top < 6) return null

        const probe = document.elementFromPoint(rect.left + rect.width / 2, (top + bottom) / 2)

        return Boolean(probe && toast.contains(probe))
    }

    const drop = (mirror: Mirror): void => {
        mirrors.delete(mirror.toast)
        mirror.clone.remove()
    }

    const update = (): void => {
        frame = 0

        const now = performance.now()

        for (const mirror of Array.from(mirrors.values())) {
            const { toast, clone } = mirror

            if (!toast.isConnected || now - mirror.startedAt > SHOWN_MAX_MS) {
                drop(mirror)
                continue
            }

            if (!mirror.decided) {
                const visible = isVisibleNatively(toast)

                if (visible === true) {
                    ignored.add(toast)
                    drop(mirror)
                    continue
                }

                if (visible === false || now - mirror.startedAt > DECIDE_MAX_MS) {
                    mirror.decided = true
                    clone.style.visibility = 'visible'
                }
            }

            const rect = toast.getBoundingClientRect()

            clone.style.left = `${rect.left}px`
            clone.style.top = `${rect.top - RAISE_PX}px`
            clone.style.opacity = getComputedStyle(toast).opacity
        }

        if (mirrors.size) frame = window.requestAnimationFrame(update)
    }

    const relay = (toast: HTMLElement): void => {
        if (mirrors.has(toast) || ignored.has(toast) || root.contains(toast)) return

        const clone = toast.cloneNode(true) as HTMLElement
        const rect = toast.getBoundingClientRect()

        clone.removeAttribute('id')
        // Своих анимаций у копии нет: её двигает update() вслед за оригиналом.
        clone.style.cssText = `position:fixed;left:${rect.left}px;top:${rect.top}px;width:${rect.width}px;margin:0;pointer-events:none;animation:none !important;transition:none !important;transform:none !important;visibility:hidden`
        layer.append(clone)
        mirrors.set(toast, { toast, clone, startedAt: performance.now(), decided: false })

        if (!frame) frame = window.requestAnimationFrame(update)
    }

    const observer = new MutationObserver((records) => {
        for (const record of records) {
            if (root.contains(record.target)) continue

            record.addedNodes.forEach((node) => {
                if (!(node instanceof HTMLElement)) return

                if (node.matches(TOAST_SELECTOR)) relay(node)
                else node.querySelectorAll<HTMLElement>(TOAST_SELECTOR).forEach(relay)
            })
        }
    })

    observer.observe(document.body, { childList: true, subtree: true })

    return () => {
        observer.disconnect()
        window.cancelAnimationFrame(frame)
        mirrors.clear()
        layer.remove()
    }
}
