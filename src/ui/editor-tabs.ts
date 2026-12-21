// Вкладки редактора «Свой текст» / «Найденный текст» и анимация переключения. Вынесено из editor.ts.
import { uiState } from './state'
import { glideThumb, placeThumb } from './segmented'
import { t } from '../i18n'
import { loadFoundCache, renderFoundTextEditor, renderTextEditor, type FoundCache } from './editor'

export type EditorTab = 'own' | 'found'

// Куда ехать содержимому при переключении: задаёт клик по вкладке, читает следующий экран.
let pendingSwitch: { from: EditorTab; slide: string; startedAt: number } | null = null

export function takeSwitch(): { from: EditorTab; slide: string; startedAt: number } | null {
    const current = pendingSwitch

    pendingSwitch = null

    return current
}

// Старое содержимое уходит в сторону, откуда «уезжает» вкладка. Шапка со вкладками остаётся на месте.
function playLeave(direction: 'left' | 'right'): Promise<void> {
    const content = uiState.content
    const items = content ? Array.from(content.children).filter((item) => !item.classList.contains('hokensync-editor-head')) : []
    const finished: Array<Promise<unknown>> = []

    for (const item of items) {
        // Содержимое, которое выехало при прошлом переключении, несёт класс выезда: он перебил бы уход.
        item.classList.remove('hokensync-slide-from-left', 'hokensync-slide-from-right')
        item.classList.add(`hokensync-leave-${direction}`)

        const animations = (item as Element & { getAnimations?: () => Animation[] }).getAnimations?.() ?? []

        for (const animation of animations) {
            finished.push(animation.finished.catch(() => undefined))
        }
    }

    return Promise.all(finished).then(() => undefined)
}

// Значки вкладок: при выборе вкладки значок коротко «оживает» (лупа сканирует, перо пишет).
const TAB_ICONS: Record<EditorTab, string> = {
    found: `
        <svg class="hokensync-tab-icon" viewBox="0 0 28 28" aria-hidden="true">
            <path d="M5.5 4.5h9.8l4.2 4.2v3.1"/>
            <path d="M15.3 4.8v4h4"/>
            <path class="hokensync-doc-lines" d="M8.3 12h6.2M8.3 15.5h5M8.3 19h4"/>
            <path class="hokensync-scan-line" d="M7.8 11.3h8.6"/>
            <g class="hokensync-lens">
                <circle cx="17.7" cy="17.4" r="4.05"/>
                <path d="m20.65 20.4 3.05 3.05"/>
                <path d="M17.7 15.7v3.4M16 17.4h3.4" opacity=".8"/>
            </g>
        </svg>
    `,
    own: `
        <svg class="hokensync-tab-icon" viewBox="0 0 28 28" aria-hidden="true">
            <path d="M5.5 4.5h9.8l4.2 4.2v5.1"/>
            <path d="M15.3 4.8v4h4"/>
            <path class="hokensync-doc-lines" d="M8.3 12h5.7M8.3 15.5h4.6M8.3 19h3.5"/>
            <path class="hokensync-write-trace" d="M7.8 22.3h6.8"/>
            <g class="hokensync-pen">
                <path d="m14.6 20.2 6.5-6.5a1.7 1.7 0 0 1 2.4 2.4L17 22.6l-3.3.9z"/>
                <path d="m19.9 14.9 2.4 2.4"/>
                <path d="m14.6 20.2 3.3 2.4"/>
            </g>
        </svg>
    `,
}

function createEditorTabs(active: EditorTab, from?: EditorTab, startedAt?: number): HTMLElement {
    const tabs = document.createElement('div')

    tabs.className = 'hokensync-tabs'
    tabs.setAttribute('role', 'tablist')
    tabs.dataset.active = active

    // Подсвеченная плашка под выбранной вкладкой: перетекает от одной вкладки к другой.
    const thumb = document.createElement('span')
    thumb.className = 'hokensync-tabs-thumb'
    thumb.setAttribute('aria-hidden', 'true')
    tabs.appendChild(thumb)

    const order: EditorTab[] = ['own', 'found']

    // Уже идёт переключение: повторные клики не нужны.
    let switching = false

    // Перезапуск анимации значка с самого начала.
    const play = (tab: HTMLButtonElement): void => {
        tab.classList.remove('playing')
        void tab.offsetWidth
        tab.classList.add('playing')
    }

    const make = (label: string, key: EditorTab, open: (prefetched?: Promise<FoundCache>) => void): HTMLButtonElement => {
        const tab = document.createElement('button')
        const text = document.createElement('span')

        tab.type = 'button'
        tab.className = key === active ? 'hokensync-tab active' : 'hokensync-tab'
        tab.dataset.tab = key
        tab.setAttribute('role', 'tab')
        tab.setAttribute('aria-selected', String(key === active))
        tab.innerHTML = TAB_ICONS[key]

        text.className = 'hokensync-tab-label'
        text.textContent = label
        tab.appendChild(text)

        // Анимация значка закончилась: класс снимаем, чтобы её можно было запустить снова.
        tab.addEventListener('animationend', () => tab.classList.remove('playing'))

        if (key !== active) {
            tab.addEventListener('click', () => {
                if (switching) return

                switching = true

                const toFound = key === 'found'
                const clickedAt = performance.now()
                // Найденный текст читаем сразу, пока старое содержимое уходит: к моменту показа он уже готов.
                const prefetched = toFound && uiState.currentTrack ? loadFoundCache(uiState.currentTrack) : undefined

                // Плашка начинает перетекать сразу по клику, новый экран продолжит её движение с того же места.
                tabs.dataset.active = key
                glideThumb(thumb, order.length, order.indexOf(active), order.indexOf(key))
                for (const other of tabs.querySelectorAll('.hokensync-tab')) other.classList.toggle('active', other === tab)

                // Сначала старое содержимое уходит в сторону, потом показываем новый экран.
                void playLeave(toFound ? 'left' : 'right').then(() => {
                    // Пока содержимое уходило, экран могли сменить (закрыли окно, сменился трек).
                    if (!tabs.isConnected) return

                    if (key === 'own') uiState.editingFound = false

                    pendingSwitch = {
                        from: active,
                        slide: toFound ? 'hokensync-slide-from-right' : 'hokensync-slide-from-left',
                        startedAt: clickedAt,
                    }
                    open(prefetched)
                })
            })
        } else {
            // Наведение на выбранную вкладку проигрывает анимацию значка.
            tab.addEventListener('mouseenter', () => play(tab))
        }

        return tab
    }

    const buttons: Record<EditorTab, HTMLButtonElement> = {
        own: make(t('Свой текст'), 'own', () => renderTextEditor()),
        found: make(t('Найденный текст'), 'found', (prefetched) => renderFoundTextEditor(prefetched)),
    }

    tabs.appendChild(buttons.own)
    tabs.appendChild(buttons.found)

    // Новый экран после клика: плашка продолжает движение, начатое на прошлом экране.
    if (from && from !== active) {
        glideThumb(thumb, order.length, order.indexOf(from), order.indexOf(active), startedAt ? performance.now() - startedAt : 0)
        // Значок новой вкладки «оживает», когда она выбрана.
        window.requestAnimationFrame(() => play(buttons[active]))
    } else {
        placeThumb(thumb, order.indexOf(active), order.length)
    }

    return tabs
}

// Шапка: статус слева, вкладки справа, на одном уровне.
export function createEditorHead(status: HTMLElement, active: EditorTab, from?: EditorTab, startedAt?: number): HTMLElement {
    const head = document.createElement('div')

    head.className = 'hokensync-editor-head'
    head.appendChild(status)
    head.appendChild(createEditorTabs(active, from, startedAt))

    return head
}
