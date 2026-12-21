// Версия аддона в шапке окна (слева сверху), оформление как у надписи в YandexMusicTime: тот же шрифт Яндекса, размер 12px,
// насыщенность 500, плавное появление сверху. Надпись ставится первой в start() и лежит выше всего (z-index 10000), чтобы
// быть видной сразу при запуске Яндекс Музыки. Мышь она пропускает: окно можно тащить за шапку.
// Скрывается настройкой «Показывать версию HokenSync»: атрибут data-hokensync-versionbadge='off' на <html> (правило в styles/00).
const BADGE_ID = 'hokensync-version-badge'

export function startVersionBadge(version: string): () => void {
    document.getElementById(BADGE_ID)?.remove()

    const badge = document.createElement('div')

    badge.id = BADGE_ID
    badge.textContent = `HokenSync ${version}`
    badge.style.cssText = [
        'position: fixed',
        'top: 0',
        'left: 0',
        'display: flex',
        'align-items: center',
        'box-sizing: border-box',
        'height: 32px',
        'max-height: 32px',
        'padding: 0 15px',
        'overflow: hidden',
        'white-space: nowrap',
        'font-family: var(--ym-font-text, "YS Text", sans-serif)',
        'font-size: 12px',
        'font-weight: 500',
        'line-height: 1',
        'letter-spacing: .5px',
        'color: var(--ym-controls-color-primary-text-enabled_variant, #fff)',
        'z-index: 10000',
        'pointer-events: none',
        'user-select: none',
    ].join(';')

    document.body.appendChild(badge)

    badge.animate([{ opacity: 0, transform: 'translateY(-10px)' }, { opacity: 1, transform: 'translateY(0)' }], { duration: 500, easing: 'ease' })

    return () => badge.remove()
}
