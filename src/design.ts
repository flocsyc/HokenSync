// «Оформление HokenSync» — общий переключатель темы, жидкого стекла, фона из обложки, параллакса и пульсации.
// По умолчанию выключено: Яндекс Музыку не перекрашиваем, её окна не размечаем, за мышью не следим.
// Значение лежит атрибутом data-hokensync-design на <html>, его ставит hoken-settings.ts.

const ATTRIBUTE = 'data-hokensync-design'

function isDesignOn(): boolean {
    return document.documentElement.getAttribute(ATTRIBUTE) === 'on'
}

// Вызывает onChange сразу и при каждом переключении оформления. Возвращает отписку.
export function watchDesign(onChange: (on: boolean) => void): () => void {
    let last: boolean | null = null

    const check = (): void => {
        const on = isDesignOn()

        if (on === last) return

        last = on
        onChange(on)
    }

    const observer = new MutationObserver(check)

    observer.observe(document.documentElement, { attributes: true, attributeFilter: [ATTRIBUTE] })
    check()

    return () => observer.disconnect()
}
