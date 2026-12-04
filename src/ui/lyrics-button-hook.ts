import { onLyricsChange } from '../lyrics-events'
import { hasNativePlainText } from '../native-lyrics'
import { resolveViewLyrics } from '../lyrics-view-source'
import { t } from '../i18n'
import { getCurrentTrack, onHostPlayerChange } from '../pulsesync'
import { showToast } from './toast'
import { ensureAutoSearch, ensureFullWords, ensureWordProbe } from '../yandex/lyrics-model'
import {
    closeLyricsView,
    closeLyricsViewForMissingLyrics,
    fullscreenPlayerZIndex,
    hasPendingReopen,
    isLyricsViewOpen,
    openLyricsView,
    refreshLyricsView,
    takePendingReopen,
} from './lyrics-view'
import { dwarn } from '../log'

// Все входы в родной текст Яндекс Музыки ведут на нашу страницу текста: кнопка в плеере, пункт меню трека
// и кнопка в полноэкранном плеере. Родной вид текста не открывается, пока у песни есть что показать.
// Кнопки ищем по data-test-id: нажатие слушаем на документе раньше обработчика приложения.
const PLAYER_BAR_BUTTON = '[data-test-id="PLAYERBAR_DESKTOP_SYNC_LYRICS_BUTTON"]'
const TRACK_MENU_ITEM = '[data-test-id="TRACK_CONTEXT_MENU_SHOW_SYNC_LYRICS_BUTTON"]'
// У песни без своего текста Яндекс вообще не рисует кнопку текста в полном экране — тогда ставим свою: точную копию родной
// (те же классы и значок) в тот же блок управления, чтобы она встала на то же место и выглядела так же.
const FAKE_FULLSCREEN_ID = 'hokensync-fs-lyrics-btn'
// Кнопка текста в полном окне трека. Нашу копию (у неё те же классы) исключаем: она не «родная».
const NATIVE_FULLSCREEN_BUTTON = `[data-test-id="SYNC_LYRICS_BUTTON"]:not(#${FAKE_FULLSCREEN_ID}), [class*="FullscreenPlayerDesktopControls_syncLyricsButton"]:not(#${FAKE_FULLSCREEN_ID})`
const FULLSCREEN_CONTROLS = '[class*="FullscreenPlayerDesktopControls_root"]'
const FULLSCREEN_BUTTON = `${NATIVE_FULLSCREEN_BUTTON}, #${FAKE_FULLSCREEN_ID}`
const TEMPLATE_KEY = 'hokensync:fs-lyrics-button'

// Как выглядит родная кнопка текста. Классы Яндекса меняются от версии к версии, поэтому при каждой встрече с родной
// кнопкой запоминаем её вид; пока ни разу не видели — берём вид из версии, с которой аддон написан.
interface ButtonTemplate {
    className: string
    html: string
}

const DEFAULT_TEMPLATE: ButtonTemplate = {
    className:
        'cpeagBA1_PblpJn8Xgtv iJVAJMgccD4vj4E4o068 zIMibMuH7wcqUoW7KH1B IlG7b1K0AD7E7AMx6F5p nHWc2sto1C6Gm0Dpw_l0 SGYcNjvjmMsXeEVGUV2Z qU2apWBO1yyEK0lZ3lPO FullscreenPlayerDesktopControls_syncLyricsButton__g6E6g',
    html: '<span class="JjlbHZ4FaP9EAcR_1DxF"><svg class="J9wTKytjOWG73QMoN5WP SyncLyricsButton_icon__m0Gdk o_v2ds2BaqtzAsRuCVjw" focusable="false" aria-hidden="true"><use xlink:href="/icons/sprite.svg#syncLyrics_m"></use></svg></span>',
}

function readTemplate(): ButtonTemplate {
    try {
        const data = JSON.parse(localStorage.getItem(TEMPLATE_KEY) ?? 'null') as Partial<ButtonTemplate> | null

        if (data && typeof data.className === 'string' && typeof data.html === 'string' && data.className && data.html) {
            return { className: data.className, html: data.html }
        }
    } catch {
        // Хранилище недоступно или запись испорчена — берём вид по умолчанию.
    }

    return DEFAULT_TEMPLATE
}

let lastRemembered = ''

function rememberTemplate(native: HTMLElement): void {
    // Без классов «неактивной» кнопки (у родной они бывают, пока Яндекс считает, что текста нет).
    const className = [...native.classList].filter((name) => name !== 'undefined' && !/disabled/i.test(name)).join(' ')
    const html = native.innerHTML.trim()

    if (!className || !html) return

    const serialized = JSON.stringify({ className, html })

    if (serialized === lastRemembered) return

    lastRemembered = serialized

    try {
        localStorage.setItem(TEMPLATE_KEY, serialized)
    } catch {
        // Не сохранилось — в следующий раз возьмём вид по умолчанию.
    }
}
const FULLSCREEN_CLOSE_BUTTON = '[data-test-id="FULLSCREEN_PLAYER_CLOSE_BUTTON"]'
const SETTING_ATTRIBUTE = 'data-hokensync-lyricspage'
const LOCKABLE_BUTTONS = `${PLAYER_BAR_BUTTON}, ${FULLSCREEN_BUTTON}`
// Появление кнопки «свернуть» = открылся полный экран: пора поставить нашу кнопку текста.
const WATCHED_BUTTONS = `${LOCKABLE_BUTTONS}, ${FULLSCREEN_CLOSE_BUTTON}`

// Что мы поменяли у кнопки, чтобы вернуть как было: у песни без текста кнопка снова должна быть неактивной.
interface Unlocked {
    disabled: boolean
    attributes: Array<[string, string]>
    classes: Array<[Element, string[]]>
}

const LOCK_ATTRIBUTES = ['data-disabled', 'aria-disabled']
// Метка разблокированной кнопки. Яндекс помечает неактивную кнопку ещё и зашифрованным классом (CSS-модули), из-за
// которого пропадает подсветка при наведении; по этой метке стили возвращают подсветку сами.
const UNLOCKED_ATTRIBUTE = 'data-hokensync-unlocked'
// Метки «показать нечего»: кнопку в панели плеера гасим (вид копируем у неактивной кнопки Яндекса), а в полном экране убираем
// совсем: у Яндекса там у песни без текста кнопки нет (стили в 09-player-button-toggle.css).
const NO_LYRICS_ATTRIBUTE = 'data-hokensync-nolyrics'
const HIDDEN_ATTRIBUTE = 'data-hokensync-hidden'

// Вид неактивной кнопки Яндекса. Его стили лежат в зашифрованных CSS-модулях, поэтому вид снимаем с самой кнопки: когда она
// неактивна у Яндекса (у песен без текста), запоминаем вычисленные цвет, прозрачность и заливку кнопки, её обёртки и значков
// (в том числе между запусками) и ставим те же значения на кнопку, которую гасим сами.
const LOOK_KEY = 'hokensync-disabled-look-v2'
const LOOK_PROPERTIES = ['opacity', 'color', 'fill', 'stroke'] as const

interface LookNode {
    target: 'self' | 'parent' | number
    style: Record<string, string>
}

let look: LookNode[] | null = null

try {
    const stored = localStorage.getItem(LOOK_KEY)

    look = stored ? (JSON.parse(stored) as LookNode[]) : null
} catch {
    look = null
}

function disabledNames(element: Element | null | undefined): string[] {
    return element ? [...element.classList].filter((name) => /disabled/i.test(name)) : []
}

// Неактивна ли кнопка у самого Яндекса (по его же признакам: disabled, aria-disabled, data-disabled, классы «…disabled…»).
function isNativelyDisabled(button: HTMLElement): boolean {
    const data = button.getAttribute('data-disabled')

    return (
        (button instanceof HTMLButtonElement && button.disabled) ||
        button.getAttribute('aria-disabled') === 'true' ||
        (data !== null && data !== 'false') ||
        disabledNames(button).length > 0 ||
        disabledNames(button.parentElement).length > 0
    )
}

function readStyle(element: Element): Record<string, string> {
    const computed = getComputedStyle(element)
    const style: Record<string, string> = {}

    for (const property of LOOK_PROPERTIES) style[property] = computed.getPropertyValue(property)

    return style
}

function learnLook(button: HTMLElement): void {
    const nodes: LookNode[] = [{ target: 'self', style: readStyle(button) }]

    if (button.parentElement) nodes.push({ target: 'parent', style: readStyle(button.parentElement) })

    button.querySelectorAll('*').forEach((element, index) => nodes.push({ target: index, style: readStyle(element) }))

    if (JSON.stringify(nodes) === JSON.stringify(look)) return

    look = nodes

    try {
        localStorage.setItem(LOOK_KEY, JSON.stringify(nodes))
    } catch {
        // Не сохранилось: в этом запуске вид всё равно запомнен в памяти.
    }
}

function isEnabled(): boolean {
    return document.documentElement.getAttribute(SETTING_ATTRIBUTE) !== 'off'
}

export function installLyricsButtonHook(): () => void {
    // Есть ли у текущей песни что показать (свой, родной или найденный текст). Обновляется при смене трека и изменении текстов.
    let available = false
    // Песня, для которой проверка текста уже дала ответ: пока ответа нет, кнопку не гасим.
    let resolvedFor = ''
    let token = 0
    let disposed = false
    const unlocked = new Map<HTMLElement, Unlocked>()

    // Яндекс Музыка блокирует кнопку текста у песен без своего текста: у песни с нашим текстом она должна нажиматься
    // и подсвечиваться при наведении, поэтому снимаем блокировку (атрибуты и классы вида «…disabled…»).
    const unlock = (button: HTMLElement): void => {
        let record = unlocked.get(button)

        if (!record) {
            record = { disabled: false, attributes: [], classes: [] }
            unlocked.set(button, record)
        }

        button.setAttribute(UNLOCKED_ATTRIBUTE, '')

        if (button instanceof HTMLButtonElement && button.disabled) {
            record.disabled = true
            button.disabled = false
        }

        for (const name of LOCK_ATTRIBUTES) {
            const value = button.getAttribute(name)

            if (value !== null) {
                record.attributes.push([name, value])
                button.removeAttribute(name)
            }
        }

        const targets: Element[] = [button, ...button.querySelectorAll('*'), ...(button.parentElement ? [button.parentElement] : [])]

        for (const element of targets) {
            const names = [...element.classList].filter((name) => /disabled/i.test(name))

            if (names.length) {
                record.classes.push([element, names])
                element.classList.remove(...names)
            }
        }
    }

    // Вернуть кнопкам прежний вид (песни без текста, настройка выключена, аддон выключен).
    const removeFakeButton = (): void => {
        document.getElementById(FAKE_FULLSCREEN_ID)?.remove()
    }

    // Своя кнопка текста в полном экране: копия родной в том же блоке управления (по центру под обложкой), если родной нет.
    const syncFakeButton = (): void => {
        const close = document.querySelector<HTMLElement>(FULLSCREEN_CLOSE_BUTTON)
        const native = document.querySelector<HTMLElement>(NATIVE_FULLSCREEN_BUTTON)
        let button = document.getElementById(FAKE_FULLSCREEN_ID)

        // Родная кнопка есть — запоминаем, как она выглядит, а нашу копию убираем.
        if (native) rememberTemplate(native)

        const host = close && !native ? document.querySelector<HTMLElement>(FULLSCREEN_CONTROLS) : null

        if (!host) {
            button?.remove()
            return
        }

        if (!button) {
            const template = readTemplate()

            button = document.createElement('button')
            button.id = FAKE_FULLSCREEN_ID
            button.setAttribute('type', 'button')
            button.setAttribute('aria-label', t('Текст песни'))
            button.className = template.className
            button.innerHTML = template.html
        }

        if (button.parentElement !== host) host.appendChild(button)
    }

    const restoreAll = (): void => {
        removeFakeButton()
        for (const [button, record] of unlocked) {
            if (!button.isConnected) continue

            button.removeAttribute(UNLOCKED_ATTRIBUTE)

            if (record.disabled && button instanceof HTMLButtonElement) button.disabled = true

            for (const [name, value] of record.attributes) button.setAttribute(name, value)
            for (const [element, names] of record.classes) element.classList.add(...names)
        }

        unlocked.clear()
        observer.takeRecords()
    }

    // Кнопка текста активна у Яндекса и тогда, когда текст подставил PulseSync, которого мы не видим. Нам показать нечего:
    // кнопку в панели плеера гасим так же, как гасит Яндекс (неактивные у Яндекса не трогаем), в полном экране убираем.
    // Исключение: у песни текст Яндекса без таймкодов, его открывает родное окно.
    const dimmed = new Map<HTMLElement, { disabled: boolean; aria: boolean; styles: Array<[HTMLElement | SVGElement, string, string, string]> }>()
    const hidden = new Set<HTMLElement>()

    const applyNoLyrics = (button: HTMLElement): void => {
        // В полном экране кнопка убирается совсем.
        if (button.matches(NATIVE_FULLSCREEN_BUTTON)) {
            button.setAttribute(HIDDEN_ATTRIBUTE, '')
            hidden.add(button)

            return
        }

        if (button.id === FAKE_FULLSCREEN_ID) return

        let record = dimmed.get(button)

        // Уже неактивная у Яндекса кнопка остаётся как есть. Вид неактивной ещё не запомнен — тоже ничего не делаем
        // (он запоминается, когда Яндекс сам гасит кнопку у песни без текста).
        if (!record && (isNativelyDisabled(button) || !look)) return

        if (!record) {
            record = { disabled: false, aria: false, styles: [] }
            dimmed.set(button, record)
        }

        button.setAttribute(NO_LYRICS_ATTRIBUTE, '')

        const children = [...button.querySelectorAll('*')]

        for (const node of look ?? []) {
            const element = node.target === 'self' ? button : node.target === 'parent' ? button.parentElement : children[node.target]

            if (!(element instanceof HTMLElement || element instanceof SVGElement)) continue

            for (const [property, value] of Object.entries(node.style)) {
                if (element.style.getPropertyValue(property) === value && element.style.getPropertyPriority(property) === 'important') continue

                record.styles.push([element, property, element.style.getPropertyValue(property), element.style.getPropertyPriority(property)])
                element.style.setProperty(property, value, 'important')
            }
        }

        if (button instanceof HTMLButtonElement && !button.disabled) {
            button.disabled = true
            record.disabled = true
        }

        if (button.getAttribute('aria-disabled') !== 'true') {
            button.setAttribute('aria-disabled', 'true')
            record.aria = true
        }
    }

    const clearNoLyrics = (): void => {
        for (const button of hidden) button.removeAttribute(HIDDEN_ATTRIBUTE)

        hidden.clear()

        for (const [button, record] of dimmed) {
            button.removeAttribute(NO_LYRICS_ATTRIBUTE)

            // Возвращаем в обратном порядке: сначала самые поздние записи.
            for (const [element, property, value, priority] of record.styles.reverse()) {
                if (value) element.style.setProperty(property, value, priority)
                else element.style.removeProperty(property)
            }

            if (record.disabled && button instanceof HTMLButtonElement) button.disabled = false
            if (record.aria) button.removeAttribute('aria-disabled')
        }

        dimmed.clear()
    }

    const syncButtons = (): void => {
        const track = getCurrentTrack()
        const nothingToShow =
            isEnabled() && !available && Boolean(track) && resolvedFor === String(track?.id) && !hasNativePlainText(String(track?.id))

        // Вид неактивной кнопки запоминаем, пока она неактивна у самого Яндекса (наших меток на ней нет).
        for (const button of document.querySelectorAll<HTMLElement>(PLAYER_BAR_BUTTON)) {
            if (!button.hasAttribute(NO_LYRICS_ATTRIBUTE) && !button.hasAttribute(UNLOCKED_ATTRIBUTE) && isNativelyDisabled(button)) learnLook(button)
        }

        if (!isEnabled() || !available) {
            removeFakeButton()
            if (unlocked.size) restoreAll()

            if (nothingToShow) {
                for (const button of document.querySelectorAll<HTMLElement>(LOCKABLE_BUTTONS)) applyNoLyrics(button)
            } else {
                clearNoLyrics()
            }

            observer.takeRecords()

            return
        }

        clearNoLyrics()

        for (const button of document.querySelectorAll<HTMLElement>(LOCKABLE_BUTTONS)) unlock(button)

        syncFakeButton()
        // Полный экран появляется с анимацией: после неё ещё раз выравниваем кнопку по «свернуть».
        window.setTimeout(() => {
            if (!disposed && isEnabled() && available) syncFakeButton()
            observer.takeRecords()
        }, 450)

        // Наши собственные изменения не должны запускать повторную проверку.
        observer.takeRecords()
    }

    const reopenAfterGap = (): void => {
        const pending = takePendingReopen()

        if (!pending || !isEnabled()) return

        if (pending.fullscreen) {
            // Текст был поверх полного экрана. Полный экран уже закрыли — значит, текст тоже не нужен.
            const zIndex = fullscreenPlayerZIndex()

            if (zIndex !== null) void openLyricsView({ zIndex, fullscreen: true }).catch(() => false)

            return
        }

        void openLyricsView().catch(() => false)
    }

    const refreshAvailability = async (): Promise<void> => {
        const current = ++token
        const track = getCurrentTrack()
        const lyrics = track ? await resolveViewLyrics(track).catch(() => null) : null

        if (disposed || current !== token) return

        if (!track) {
            window.setTimeout(() => {
                if (!disposed && current === token) void refreshAvailability()
            }, 1000)
        }

        available = Boolean(lyrics)
        resolvedFor = track ? String(track.id) : ''

        // У нового трека нет текста — страница закрывается, но запоминает, что была открыта. Заиграл трек
        // с текстом — открывается сама. Если текст был закрыт (или открыт просто полный экран), ничего само не откроется.
        if (!available && isLyricsViewOpen()) closeLyricsViewForMissingLyrics()
        else if (available && isLyricsViewOpen()) void refreshLyricsView()
        else if (available && hasPendingReopen()) reopenAfterGap()

        // Показывать нечего: ищем текст сами (LRCLIB). Когда найдётся, он сохранится в кэш, придёт событие об изменении
        // текстов, и эта проверка повторится уже с текстом.
        // Текст Яндекса без таймкодов сюда не попадает — для нас это «текста нет», и поиск идёт так же.
        if (!available && track) void ensureAutoSearch(track).catch((error) => dwarn('[HokenSync] Автопоиск текста не удался:', error))

        // Текст есть только у Яндекса: проверяем, нет ли в LRCLIB такого же с пословной разметкой (он ставится выше).
        if (lyrics?.origin === 'native' && track) void ensureWordProbe(track).catch(() => undefined)

        // Найденный текст размечен по словам не у всех строк: ищем запись, где слова есть у всех.
        if (lyrics?.origin === 'found' && track) void ensureFullWords(track).catch(() => undefined)

        syncButtons()
    }

    let pending = false

    // Реагируем только на изменения самих кнопок (и обёрток, у которых мы снимали классы): на странице постоянно
    // меняются тысячи других атрибутов, и перебирать из-за них кнопки не нужно.
    const touchesButtons = (record: MutationRecord): boolean => {
        if (record.type === 'childList') {
            return [...record.addedNodes].some(
                (node) => node instanceof Element && (node.matches(WATCHED_BUTTONS) || node.querySelector(WATCHED_BUTTONS) !== null),
            )
        }

        const target = record.target as Element

        return target.closest(LOCKABLE_BUTTONS) !== null || [...unlocked.keys()].some((button) => button.parentElement === target)
    }

    const observer = new MutationObserver((records) => {
        if (pending || disposed || !records.some(touchesButtons)) return

        pending = true
        queueMicrotask(() => {
            pending = false

            if (!disposed) syncButtons()
        })
    })

    observer.observe(document.body ?? document.documentElement, {
        subtree: true,
        childList: true,
        attributes: true,
        attributeFilter: ['disabled', 'aria-disabled', 'data-disabled', 'class'],
    })

    // Повторное нажатие на родную кнопку, когда нам показать нечего: его не перехватываем.
    let bypass = false

    // Нажатие перехватываем всегда, а не только когда проверка текста уже закончилась: сразу после запуска или смены
    // трека она ещё идёт, и раньше в это время открывался родной текст Яндекса. Теперь сначала пробуем открыть
    // нашу страницу, и только если показать точно нечего — отдаём нажатие Яндексу.
    const onClick = (event: Event): void => {
        if (bypass) return

        const target = event.target instanceof Element ? event.target : null

        if (!target || !isEnabled()) return

        const button = target.closest<HTMLElement>(`${PLAYER_BAR_BUTTON}, ${TRACK_MENU_ITEM}, ${FULLSCREEN_BUTTON}`)

        if (!button) return

        event.preventDefault()
        event.stopImmediatePropagation()

        if (isLyricsViewOpen()) {
            // Повторное нажатие кнопки текста: в полноэкранном плеере обложка плавно возвращается в центр.
            closeLyricsView({ toCover: true })
            return
        }

        const fallback = (opened: boolean): void => {
            if (opened || disposed || !button.isConnected || button.id === FAKE_FULLSCREEN_ID) return

            // Показать на нашей странице нечего. Родное окно открываем только для текста Яндекса без таймкодов (его показывает
            // только оно). Иначе родное окно не открываем: в нём мог бы оказаться текст, подставленный PulseSync, которого
            // мы не видим, а окно текста должно быть нашим. Вместо него — уведомление.
            const current = getCurrentTrack()

            if (!current || !hasNativePlainText(String(current.id))) {
                showToast('Текста пока нет', 'info', t('HokenSync не нашёл текст для этой песни. Если найдёт, кнопка откроет его.'))

                return
            }

            bypass = true

            try {
                button.click()
            } finally {
                bypass = false
            }
        }

        // Из полного окна трека: страница открывается прямо над ним, как родной текст Яндекс Музыки. Не нашли слой окна —
        // закрываем окно и открываем обычную страницу.
        if (button.matches(FULLSCREEN_BUTTON)) {
            const zIndex = fullscreenPlayerZIndex()

            if (zIndex === null) {
                document.querySelector<HTMLElement>(FULLSCREEN_CLOSE_BUTTON)?.click()
                void openLyricsView().catch(() => false)
            } else {
                void openLyricsView({ zIndex, fullscreen: true }).catch(() => false).then(fallback)
            }

            return
        }

        void openLyricsView().catch(() => false).then(fallback)
    }

    document.addEventListener('click', onClick, true)
    window.addEventListener('resize', syncButtons)

    // Настройку выключили: страницу закрываем, кнопки возвращаем Яндекс Музыке.
    const settingObserver = new MutationObserver(() => {
        if (isEnabled()) return

        if (isLyricsViewOpen()) closeLyricsView()

        restoreAll()
        clearNoLyrics()
    })

    settingObserver.observe(document.documentElement, { attributes: true, attributeFilter: [SETTING_ATTRIBUTE] })

    const stopLyrics = onLyricsChange(() => void refreshAvailability())
    let lastTrackId = ''
    const stopPlayer = onHostPlayerChange((snapshot) => {
        const id = String(snapshot.track?.id ?? '')

        if (id === lastTrackId) return

        lastTrackId = id
        void refreshAvailability()
    })

    void refreshAvailability()

    return () => {
        disposed = true
        document.removeEventListener('click', onClick, true)
        window.removeEventListener('resize', syncButtons)
        restoreAll()
        clearNoLyrics()
        observer.disconnect()
        settingObserver.disconnect()
        stopLyrics()
        stopPlayer?.()
        closeLyricsView()
    }
}
