// «Поток исполнителей» рядом с кнопкой очереди: при наведении на кнопку очереди в нижней панели плеера через полсекунды над ней
// появляется обычная подсказка про очередь (заголовок и текст, без значка), а под ней по центру небольшая кнопка «Поток исполнителей»
// (значок, заголовок, клавиши в рамках): клик открывает панель потока; своей подсказки у неё нет. В нижнюю панель своих кнопок мы не добавляем.
// Стоит над кнопкой с отступом QUEUE_POP_OFFSET, как остальные подсказки; прозрачный отступ часть карточки, поэтому она держится, пока над ней
// или над кнопкой курсор. Слушатели висят на документе (делегирование), поэтому перерисовка панели плеера им не мешает.
import { t } from '../i18n'
import { dlog } from '../log'
import { getHokenSettings, hotkeyKeys } from '../hoken-settings'
import { ICON_STREAM, isStreamPanelOpen, STREAM_BUTTON_ATTRIBUTE } from './stream-panel'

const QUEUE_BUTTON = '[data-test-id="PLAYERBAR_DESKTOP_PLAY_QUEUE_BUTTON"]'
const POP_ID = 'hokensync-queue-pop'
// Отступ карточки от кнопки (как GAP_PX у остальных подсказок). Он прозрачный, но часть карточки: курсор проходит по нему вверх, не теряя её.
const QUEUE_POP_OFFSET = 10
const EDGE_PX = 8
// Ширина подсказки про очередь (px). Кнопка потока под ней уже и стоит по центру. Расстояние между ними задаёт gap у #hokensync-queue-pop в CSS.
const POP_WIDTH = 300
const OPEN_DELAY_MS = 450
const CLOSE_DELAY_MS = 250

export function startQueueHover(toggleStream: () => void): () => void {
    let pop: HTMLElement | null = null
    let openTimer = 0
    let closeTimer = 0

    const overButton = (target: EventTarget | null): boolean => target instanceof Element && Boolean(target.closest(QUEUE_BUTTON))
    const overPop = (target: EventTarget | null): boolean => target instanceof Element && Boolean(target.closest(`#${POP_ID}`))

    const hide = (): void => {
        window.clearTimeout(openTimer)
        window.clearTimeout(closeTimer)
        openTimer = 0
        closeTimer = 0

        const element = pop

        pop = null

        if (!element) return

        element.classList.remove('is-open')
        window.setTimeout(() => element.remove(), 160)
    }

    const show = (): void => {
        openTimer = 0

        const button = document.querySelector<HTMLElement>(QUEUE_BUTTON)

        if (!button || pop) return

        const rect = button.getBoundingClientRect()
        const element = document.createElement('div')

        // Подсказка про очередь (как остальные подсказки HokenSync: заголовок и текст) и под ней по центру кнопка потока.
        const info = document.createElement('div')
        const infoTitle = document.createElement('div')
        const infoText = document.createElement('div')

        info.className = 'hs-qp-card hs-qp-info'
        infoTitle.className = 'hokensync-tooltip-title'
        infoTitle.textContent = t('Очередь')
        infoText.className = 'hokensync-tooltip-text'
        infoText.textContent = t('Песни, которые будут играть дальше. Нажми, чтобы открыть очередь.')
        info.append(infoTitle, infoText)

        const card = document.createElement('button')
        const icon = document.createElement('span')
        const title = document.createElement('span')
        const keys = document.createElement('span')

        element.id = POP_ID
        element.style.bottom = `${Math.round(window.innerHeight - rect.top)}px`
        element.style.paddingBottom = `${QUEUE_POP_OFFSET}px`
        // Кнопка потока: значок, подпись и клавиши в одной строке; своей подсказки у неё нет.
        card.type = 'button'
        card.className = 'hs-qp-stream'
        card.setAttribute(STREAM_BUTTON_ATTRIBUTE, '')
        card.setAttribute('aria-label', t('Поток исполнителей'))
        card.classList.toggle('is-active', isStreamPanelOpen())
        icon.className = 'hs-qp-stream-icon'
        icon.innerHTML = ICON_STREAM
        title.className = 'hs-qp-stream-title'
        title.textContent = t('Поток исполнителей')
        keys.className = 'hokensync-tooltip-keys'
        keys.replaceChildren(
            ...hotkeyKeys(getHokenSettings().hotkeyStream).map((key) => {
                const cap = document.createElement('kbd')

                cap.textContent = key

                return cap
            }),
        )
        card.append(icon, title, keys)
        card.addEventListener('click', () => {
            hide()
            toggleStream()
        })
        element.append(info, card)
        document.body.appendChild(element)

        // Подсказка по центру кнопки очереди, кнопка потока под ней по центру подсказки; у края окна всё сдвигается внутрь.
        const left = Math.min(Math.max(EDGE_PX, rect.left + rect.width / 2 - POP_WIDTH / 2), window.innerWidth - POP_WIDTH - EDGE_PX)

        element.style.width = `${POP_WIDTH}px`
        element.style.left = `${Math.round(left)}px`

        dlog('[HokenSync] Подсказка очереди:', { button: { left: Math.round(rect.left), right: Math.round(rect.right), top: Math.round(rect.top) }, left: Math.round(left), width: POP_WIDTH, window: window.innerWidth })
        void element.offsetWidth
        element.classList.add('is-open')
        pop = element
    }

    const onOver = (event: PointerEvent): void => {
        if (overButton(event.target)) {
            window.clearTimeout(closeTimer)

            if (!pop && !openTimer) openTimer = window.setTimeout(show, OPEN_DELAY_MS)
        } else if (overPop(event.target)) {
            window.clearTimeout(closeTimer)
        }
    }

    const onOut = (event: PointerEvent): void => {
        if (!overButton(event.target) && !overPop(event.target)) return
        if (overButton(event.relatedTarget) || overPop(event.relatedTarget)) return

        window.clearTimeout(openTimer)
        openTimer = 0
        window.clearTimeout(closeTimer)
        closeTimer = window.setTimeout(hide, CLOSE_DELAY_MS)
    }

    // Нажали на кнопку очереди: открывается панель очереди, подсказка с размытием поверх неё не нужна.
    const onPress = (event: Event): void => {
        if (overButton(event.target)) hide()
    }

    document.addEventListener('pointerover', onOver, true)
    document.addEventListener('pointerout', onOut, true)
    document.addEventListener('pointerdown', onPress, true)

    return () => {
        document.removeEventListener('pointerover', onOver, true)
        document.removeEventListener('pointerout', onOut, true)
        document.removeEventListener('pointerdown', onPress, true)
        hide()
        document.getElementById(POP_ID)?.remove()
    }
}
