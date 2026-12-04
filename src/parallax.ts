// Параллакс фона, как в ChromaSync: обложка на фоне слегка смещается вслед за мышью.
// Смещение пишется CSS-переменными --hs-px/--hs-py прямо на слои фона (а не на <html>), чтобы не пересчитывать стили всей страницы.
// В режиме «Отключить анимации» фон не двигается. Параллакс — часть «Оформление HokenSync»: без него за мышью не следим.

import { watchDesign } from './design'

const INTENSITY = 25
const TARGETS = '#hokensync-cover-bg, #hokensync-lyrics-view .hs-lv-backdrop, [class*="FullscreenPlayerDesktop_root"]'

function resetTargets(): void {
    for (const element of document.querySelectorAll<HTMLElement>(TARGETS)) {
        element.style.removeProperty('--hs-px')
        element.style.removeProperty('--hs-py')
    }
}

export function startParallax(): () => void {
    let frame = 0
    let x = window.innerWidth / 2
    let y = window.innerHeight / 2

    const apply = (): void => {
        frame = 0

        if (document.documentElement.getAttribute('data-hokensync-anim') === 'off') return

        // Пока открыта очередь или окно ЯМ, фон не двигаем: иначе размытие под ними
        // пересчитывается на каждом движении мыши, и FPS падает.
        if (document.querySelector("[data-hs-ymwin='box'], [class*='PlayQueue_root']")) return

        const dx = `${((x / window.innerWidth - 0.5) * INTENSITY).toFixed(1)}px`
        const dy = `${((y / window.innerHeight - 0.5) * INTENSITY).toFixed(1)}px`

        for (const element of document.querySelectorAll<HTMLElement>(TARGETS)) {
            element.style.setProperty('--hs-px', dx)
            element.style.setProperty('--hs-py', dy)
        }
    }

    const onMove = (event: MouseEvent): void => {
        x = event.clientX
        y = event.clientY

        if (!frame) frame = requestAnimationFrame(apply)
    }

    const stop = (): void => {
        window.removeEventListener('mousemove', onMove)
        if (frame) cancelAnimationFrame(frame)
        frame = 0
        resetTargets()
    }

    const stopDesignWatch = watchDesign((on) => {
        if (on) window.addEventListener('mousemove', onMove, { passive: true })
        else stop()
    })

    return () => {
        stopDesignWatch()
        stop()
    }
}
