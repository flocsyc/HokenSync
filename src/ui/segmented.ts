// Общий бегунок для переключателей «Свой текст / Найденный текст» и «Свои / Найденные / Все».
// Бегунок не просто едет, а «перетекает»: сначала вытягивается передним краем к новой вкладке,
// потом подтягивает задний край и чуть пружинит на месте.

export const GLIDE_DURATION = 560

function animationsOff(): boolean {
    return (
        document.documentElement.getAttribute('data-hokensync-anim') === 'off' ||
        window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true
    )
}

// Положение бегунка для вкладки index: отступы слева и справа в процентах от ширины дорожки.
function edges(index: number, count: number): { left: number; right: number } {
    const step = 100 / count

    return { left: index * step, right: (count - 1 - index) * step }
}

// Ставит бегунок на вкладку без анимации.
export function placeThumb(thumb: HTMLElement, index: number, count: number): void {
    const { left, right } = edges(index, count)

    thumb.style.left = `${left}%`
    thumb.style.right = `${right}%`
}

// Перетекание бегунка с вкладки from на вкладку to.
// elapsed — сколько миллисекунд анимация уже идёт: так новый экран продолжает движение с того же места, а не начинает заново.
export function glideThumb(thumb: HTMLElement, count: number, from: number, to: number, elapsed = 0): void {
    placeThumb(thumb, to, count)

    if (from === to || animationsOff() || elapsed >= GLIDE_DURATION || typeof thumb.animate !== 'function') return

    const a = edges(from, count)
    const b = edges(to, count)
    const toRight = to > from

    // Передний край приезжает первым, задний догоняет: бегунок на миг становится длиннее.
    const stretch = toRight
        ? { left: a.left + (b.left - a.left) * 0.22, right: b.right }
        : { left: b.left, right: a.right + (b.right - a.right) * 0.22 }

    const animation = thumb.animate(
        [
            { left: `${a.left}%`, right: `${a.right}%`, easing: 'cubic-bezier(.45, 0, .2, 1)' },
            { left: `${stretch.left}%`, right: `${stretch.right}%`, offset: 0.42, easing: 'cubic-bezier(.2, .9, .3, 1.25)' },
            { left: `${b.left}%`, right: `${b.right}%` },
        ],
        { duration: GLIDE_DURATION },
    )

    animation.currentTime = Math.max(0, elapsed)
}
