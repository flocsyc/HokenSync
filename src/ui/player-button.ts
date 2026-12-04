import { t } from '../i18n'
import { attachTooltip } from './tooltip'
import { applyIconAnimation, getHokenSettings, hotkeyKeys } from '../hoken-settings'
import { dwarn } from '../log'

const PLAYER_BAR = '[data-test-id="PLAYERBAR_DESKTOP"]'
const QUEUE_BUTTON = '[data-test-id="PLAYERBAR_DESKTOP_PLAY_QUEUE_BUTTON"]'
const SYNC_LYRICS_BUTTON = '[data-test-id="PLAYERBAR_DESKTOP_SYNC_LYRICS_BUTTON"]'
const OWN_ATTRIBUTE = 'data-hokensync-open'

// Значок: буквы H и S, сцепленные как кольца. H выше и левее, S ниже и правее.
// В первом пересечении S проходит поверх H (в H вырезан зазор), во втором H проходит поверх S (зазор в S).
// Цвет: тёплый золото-коралловый градиент с медленным переливанием, чтобы значок не терялся на фиолетовом фоне плеера.
const HS_S = 'M20.2 13.2C19.4 11.6 17.8 10.6 15.6 10.6C12.2 10.6 9.2 11.9 9.2 13.8C9.2 17.4 20.4 15.6 20.4 19C20.4 20.8 18.4 22.1 15.6 22.1C13 22.1 11 21.2 10.2 19.6'
const HS_H = 'M4 3.5v10.5M12 3.5v13.3M4 8.6h8'
export const ICON_SHAPES =
    '<defs>' +
    '<linearGradient id="hokensync-hs-grad" x1="0" y1="0" x2="1" y2="1" spreadMethod="reflect">' +
    '<stop offset="0" stop-color="#fff1b8"/><stop offset=".45" stop-color="#ffc25a"/>' +
    '<stop offset=".8" stop-color="#ff8a5c"/><stop offset="1" stop-color="#ff6f91"/>' +
    '<animateTransform attributeName="gradientTransform" type="translate" values="-0.5 -0.5;0.5 0.5;-0.5 -0.5" dur="5s" repeatCount="indefinite"/>' +
    '</linearGradient>' +
    '<mask id="hokensync-hs-mask-h" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><rect width="24" height="24" fill="#fff"/><circle cx="12" cy="11.14" r="1.95" fill="#000"/></mask>' +
    '<mask id="hokensync-hs-mask-s" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><rect width="24" height="24" fill="#fff"/><circle cx="12" cy="15.97" r="1.95" fill="#000"/></mask>' +
    '</defs>' +
    '<g transform="translate(12 12) scale(.95) translate(-12.2 -12.8)" style="stroke:url(#hokensync-hs-grad)">' +
    `<g mask="url(#hokensync-hs-mask-s)"><path d="${HS_S}"/></g>` +
    `<g mask="url(#hokensync-hs-mask-h)"><path d="${HS_H}"/></g>` +
    '</g>'

function findQueueButton(): HTMLButtonElement | null {
    // Кнопка очереди из нижней панели; если саму панель найти не удалось, берём любую такую кнопку.
    return (
        document.querySelector<HTMLButtonElement>(`${PLAYER_BAR} ${QUEUE_BUTTON}`) ??
        document.querySelector<HTMLButtonElement>(QUEUE_BUTTON)
    )
}

// Копия кнопки очереди: размеры, цвета и hover берутся у плеера, а не из хэшированных классов.
function cloneQueueButton(queue: HTMLButtonElement, attribute: string, testId: string, label: string): HTMLButtonElement {
    const button = queue.cloneNode(true) as HTMLButtonElement

    button.setAttribute(attribute, 'true')
    button.setAttribute('data-test-id', testId)
    button.setAttribute('aria-label', t(label))
    button.setAttribute('aria-hidden', 'false')
    button.setAttribute('type', 'button')
    button.removeAttribute('title')

    // Состояния кнопки очереди (id, «нажата», «открыто меню», «отключена») копиям не нужны.
    for (const name of ['id', 'aria-pressed', 'aria-expanded', 'aria-haspopup', 'aria-controls', 'disabled', 'aria-disabled']) {
        button.removeAttribute(name)
    }

    button.disabled = false

    return button
}

function insertButton(openUi: () => void): void {
    // Родная кнопка текста Яндекса в нижней панели: наша встаёт справа от неё.
    // Если её нет (Яндекс снова убрал), встаём слева от кнопки очереди.
    const lyrics = document.querySelector<HTMLButtonElement>(`${PLAYER_BAR} ${SYNC_LYRICS_BUTTON}`)
    const anchor = lyrics ?? findQueueButton()

    if (!anchor || !anchor.parentElement) return

    const existing = document.querySelector<HTMLElement>(`[${OWN_ATTRIBUTE}]`)

    if (existing) {
        // Кнопка текста появилась позже нашей кнопки: переставляем нашу справа от неё.
        if (lyrics && lyrics.nextElementSibling !== existing) lyrics.after(existing)

        return
    }

    // Копия соседней кнопки панели: размеры, цвета и hover берутся у плеера.
    const button = cloneQueueButton(anchor, OWN_ATTRIBUTE, 'HOKENSYNC_OPEN_BUTTON', 'Открыть HokenSync')
    const svg = button.querySelector('svg')

    if (svg) {
        svg.setAttribute('viewBox', '0 0 24 24')
        svg.setAttribute('style', 'fill:none;stroke-width:2;stroke-linecap:round;stroke-linejoin:round')
        svg.innerHTML = ICON_SHAPES
    }

    button.addEventListener('click', (event) => {
        event.preventDefault()
        event.stopPropagation()
        openUi()
    })

    attachTooltip(button, 'Меню HokenSync', 'Открывает главное меню аддона, позволяющее управлять текстом', hotkeyKeys(getHokenSettings().hotkeyOpen))

    if (lyrics) lyrics.after(button)
    else anchor.before(button)

    getHokenSettings()
    applyIconAnimation()
}

// Старые версии ставили свою кнопку в полноэкранный плеер (слева сверху). Её больше нет: если она осталась
// от прошлой версии аддона без перезапуска, убираем.
const FULLSCREEN_ATTRIBUTE = 'data-hokensync-fullscreen'

function removeFullscreenButton(): void {
    document.querySelectorAll(`[${FULLSCREEN_ATTRIBUTE}]`).forEach((element) => element.remove())
}

// Панель плеера пересобирается React-ом, поэтому при изменениях страницы проверяем, что кнопка на месте
// (не чаще одного раза за кадр).
// Возвращает функцию отключения: наблюдатель снимается, кнопка убирается из панели и больше не возвращается.
export function installPlayerButton(openUi: () => void): () => void {
    let scheduled = false
    let frame = 0
    let disposed = false
    let observer: MutationObserver | null = null

    const ensure = (): void => {
        scheduled = false
        frame = 0

        if (disposed) return

        try {
            insertButton(openUi)
        } catch (error) {
            dwarn('[HokenSync] Не удалось добавить кнопку в панель плеера:', error)
        }

        removeFullscreenButton()
    }

    const schedule = (): void => {
        if (scheduled) return

        scheduled = true
        frame = window.requestAnimationFrame(ensure)
    }

    const start = (): void => {
        if (disposed) return

        observer = new MutationObserver(schedule)
        observer.observe(document.body, { childList: true, subtree: true })
        schedule()
    }

    if (document.body) start()
    else document.addEventListener('DOMContentLoaded', start, { once: true })

    return () => {
        disposed = true
        observer?.disconnect()
        observer = null
        window.cancelAnimationFrame(frame)
        document.removeEventListener('DOMContentLoaded', start)
        document.querySelectorAll(`[${OWN_ATTRIBUTE}]`).forEach((element) => element.remove())
        removeFullscreenButton()
    }
}
