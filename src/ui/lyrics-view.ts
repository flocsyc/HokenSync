import { dlog, dwarn, isDebugEnabled } from '../log'
import { t, tLabel } from '../i18n'
import { attachWords, buildPlainEntries, buildViewEntries, describeWordAlignment, findActiveIndex, type BreakEntry, type ViewEntry } from '../lyrics-view-model'
import { resolveViewLyrics, type ViewLyrics } from '../lyrics-view-source'
import { isStopArmed, toggleStopAfterTrack } from '../stop-after-track'
import { startNotificationRelay } from './notification-relay'
import { showToast } from './toast'
import { attachTooltip } from './tooltip'
import { WordLyricsAnimator } from './word-lyrics/animator'
import { buildWordLine } from './word-lyrics/build'
import type { LyricWordLine } from './word-lyrics/types'
import {
    getCurrentTrack,
    getPlaybackSample,
    getRepeatMode,
    getVolume,
    isPlaying,
    isTrackLiked,
    nextTrack,
    onHostRouteChange,
    previousTrack,
    setProgress,
    setRepeatMode,
    setTrackLiked,
    setVolume,
    togglePlayPause,
    type CurrentTrack,
} from '../pulsesync'

// Страница текста (по образцу Spicy Lyrics): слева обложка, название и управление, справа крупный текст с подсветкой
// текущей строки, размытием дальних строк, мутной подложкой под строкой при наведении и точками на проигрышах.
// Два режима:
//  - обычный: страница на всё окно под заголовком, открывается быстро и мягко;
//  - из полноэкранного плеера: страница ложится прямо на окно трека, обложка плавно переезжает из центра влево,
//    справа проявляется текст; кнопка текста и Escape возвращают обложку в центр так же плавно (как родной текст ЯМ), а кнопка «Закрыть» уводит всё вниз.

const ROOT_ID = 'hokensync-lyrics-view'
const TITLE_BAR_SELECTOR = '[class*="TitleBar_root"]'
// Кнопка «…» плеера Яндекс Музыки: страница вызывает её, чтобы открыть родное меню трека.
// Ссылки и пункты меню Яндекс Музыки: переход по ним закрывает страницу текста.
const NAVIGATION_SELECTOR = 'a[href^="/"]:not([href^="//"]), [data-test-id^="NAVBAR_NAVIGATION_ITEM"]'
const FULLSCREEN_MODAL = '[data-test-id="FULLSCREEN_PLAYER_MODAL"], [class*="FullscreenPlayerDesktop_root"]'
// Метки на элементах полноэкранного плеера, пока поверх него открыт текст: "1" — спрятан, "0" — проявляется обратно.
const FS_HIDDEN_ATTRIBUTE = 'data-hokensync-fs-hidden'
// Родная обложка: пока наша обложка летит, родная невидима (место в вёрстке сохраняется).
const FS_COVER_ATTRIBUTE = 'data-hokensync-fs-cover'
// Плеер внизу экрана: в нём ищем то, что открывает полноэкранный плеер.
const PLAYER_BAR_ROOT = '[class*="PlayerBarDesktopWithBackgroundProgressBar_root"]'
// Самый верхний слой: под ним полноэкранный плеер открывается незаметно, пока обложка не полетит на место.
const TOP_LAYER = 2147483000
const FULLSCREEN_WAIT_MS = 1800
// Всплывающие меню Яндекс Музыки: в полноэкранном режиме поднимаем их над страницей текста.
const POPUP_SELECTOR = '[role="menu"], [data-test-id*="CONTEXT_MENU"], [class*="ContextMenu"], [class*="Popover"], [data-floating-ui-portal]'
// Сколько ждём появления меню после нажатия «…».
const POPUP_WAIT_MS = 1500
// Кнопка закрытия полноэкранного плеера: наша «свернуть» закрывает и текст, и окно трека.
const FULLSCREEN_CLOSE_BUTTON = '[data-test-id="FULLSCREEN_PLAYER_CLOSE_BUTTON"]'
// Волна на полосе перемотки: высота гребня, длина волны и скорость бега (радиан в секунду).
const WAVE_LINE = 8
// Радиус круглого ползунка (пока тянут — чуть больше).
const THUMB_RADIUS = 8
// Сколько гаснет старый текст при смене трека, прежде чем появится новый.
const SWITCH_OUT_MS = 220
// Проигрыш: точки схлопываются за это время (как переход в CSS) и исчезают ровно к началу строки.
const BREAK_EXIT_SECONDS = 0.45
// Размытие зависит от места строки на экране: в полосе вокруг этой высоты строки чёткие, дальше — сильнее размыты.
const FOCUS_POSITION = 0.42
const FOCUS_BAND = 0.24
const BLUR_STEP = 0.14
const BLUR_MAX = 2.5
// После ручной прокрутки колесом автопрокрутка не мешает столько миллисекунд.
const MANUAL_SCROLL_PAUSE_MS = 3500
// На какой высоте области текста держится текущая строка (0 — сверху, 1 — снизу).
const ACTIVE_LINE_POSITION = 0.36
// Жёсткость автопрокрутки: чем больше, тем быстрее текст догоняет строку.
const SCROLL_STIFFNESS = 7
// Переезд обложки в полноэкранном плеере.
const FS_MOVE_MS = 720
// Сколько страница текста уезжает вниз при закрытии.
const CLOSE_MS = 200
const FS_EASING = 'cubic-bezier(.65, 0, .35, 1)'
const OUT_EASING = 'cubic-bezier(.22, 1, .36, 1)'
const DOTS = 3

const ICONS = {
    close: '<svg viewBox="0 0 24 24"><path d="M6 9l6 6 6-6" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    previous: '<svg viewBox="0 0 24 24"><path d="M6 6h2v12H6zM20 6v12L9.5 12z" fill="currentColor"/></svg>',
    next: '<svg viewBox="0 0 24 24"><path d="M16 6h2v12h-2zM4 6l10.5 6L4 18z" fill="currentColor"/></svg>',
    play: '<svg viewBox="0 0 24 24"><path d="M8 5.5v13a1 1 0 0 0 1.5.86l10.5-6.5a1 1 0 0 0 0-1.72L9.5 4.64A1 1 0 0 0 8 5.5z" fill="currentColor"/></svg>',
    pause: '<svg viewBox="0 0 24 24"><rect x="6" y="5" width="4" height="14" rx="1.2" fill="currentColor"/><rect x="14" y="5" width="4" height="14" rx="1.2" fill="currentColor"/></svg>',
    like: '<svg viewBox="0 0 24 24"><path d="M12 20.5s-7.7-4.6-9.5-9.4C1.2 7.7 3.4 4.5 6.6 4.5c2 0 3.5 1 4.3 2.5h2.2c.8-1.5 2.3-2.5 4.3-2.5 3.2 0 5.4 3.2 4.1 6.6-1.8 4.8-9.5 9.4-9.5 9.4z" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg>',
    stop: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8.6" fill="none" stroke="currentColor" stroke-width="1.9"/><rect x="8.9" y="8.9" width="6.2" height="6.2" rx="1.4" fill="currentColor"/></svg>',
    repeat: '<svg viewBox="0 0 24 24"><path d="M17 3l3.5 3.5L17 10M3.5 12V10.5a4 4 0 0 1 4-4H20M7 21l-3.5-3.5L7 14M20.5 12v1.5a4 4 0 0 1-4 4H4" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    repeatOne: '<svg viewBox="0 0 24 24"><path d="M17 3l3.5 3.5L17 10M3.5 12V10.5a4 4 0 0 1 4-4H20M7 21l-3.5-3.5L7 14M20.5 12v1.5a4 4 0 0 1-4 4H4M11 10.6l1.6-1.1v6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    volume: '<svg viewBox="0 0 24 24"><path d="M10.6 4.6 6.4 8.3H3.6c-.9 0-1.6.7-1.6 1.6v4.2c0 .9.7 1.6 1.6 1.6h2.8l4.2 3.7c.7.6 1.7.1 1.7-.8V5.4c0-.9-1-1.4-1.7-.8z" fill="currentColor"/><path class="hs-vol-low" d="M15.3 9.3a1 1 0 0 1 1.4 0 3.8 3.8 0 0 1 0 5.4 1 1 0 0 1-1.4-1.4 1.8 1.8 0 0 0 0-2.6 1 1 0 0 1 0-1.4z" fill="currentColor"/><path class="hs-vol-high" d="M18 6.6a1 1 0 0 1 1.4 0 7.6 7.6 0 0 1 0 10.8 1 1 0 0 1-1.4-1.4 5.6 5.6 0 0 0 0-8 1 1 0 0 1 0-1.4z" fill="currentColor"/><path class="hs-vol-mute" d="M15.4 9.1a1 1 0 0 1 1.4 0l1.6 1.5 1.5-1.5a1 1 0 1 1 1.4 1.4L19.8 12l1.5 1.5a1 1 0 0 1-1.4 1.4l-1.5-1.5-1.6 1.5a1 1 0 0 1-1.4-1.4l1.6-1.5-1.6-1.5a1 1 0 0 1 0-1.4z" fill="currentColor"/></svg>',
    lyrics: '<svg viewBox="0 0 24 24"><path d="M4 6h16M4 11h16M4 16h9" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/><circle cx="18" cy="17.5" r="2.5" fill="currentColor"/></svg>',
}

interface FullscreenContext {
    modal: HTMLElement
    cover: HTMLElement | null
    coverImage: string
    hidden: HTMLElement[]
}

interface ViewState {
    root: HTMLElement
    backdrop: HTMLElement
    nowPlaying: HTMLElement
    details: HTMLElement[]
    cover: HTMLElement
    clockCurrent: HTMLElement
    clockTotal: HTMLElement
    wave: HTMLCanvasElement
    waveAmp: number
    wavePhase: number
    progressValue: number
    titleEl: HTMLElement
    artistEl: HTMLElement
    likeButton: HTMLElement
    repeatButton: HTMLElement
    stopButton: HTMLElement
    close: HTMLElement
    right: HTMLElement
    scroll: HTMLElement
    list: HTMLElement
    entries: ViewEntry[]
    elements: HTMLElement[]
    // Строки с пословной разметкой (по номеру записи): их слова ведёт wordAnimator. У остальных строк null.
    wordLines: Array<LyricWordLine | null>
    wordAnimator: WordLyricsAnimator
    trackId: string
    albumId: string
    likeCheckedAt: number
    duration: number
    activeIndex: number
    frame: number
    lastFrameAt: number
    scrollPos: number
    loadToken: number
    manualScrollAt: number
    lastWait: string
    lastClock: string
    liked: boolean
    fullscreen: FullscreenContext | null
    volume: HTMLElement
    volumeLevel: number
    volumeDragging: boolean
    // Положение ползунка перемотки (0–1), пока его тянут; после отпускания держим его, пока плеер не догонит.
    seeking: number | null
    seekRelease: { time: number; at: number } | null
    blur: string[]
    // Идёт переход в полноэкранный плеер: клики и смена адреса в этот момент страницу не закрывают.
    transitioning: boolean
    // Что поменяли в стилях приложения, пока открыто меню «…»: элемент и исходные значения свойств.
    raised: Array<{ element: HTMLElement; props: Array<[string, string]> }>
    popupFrame: number
    cleanups: Array<() => void>
}

let view: ViewState | null = null

export function isLyricsViewOpen(): boolean {
    return view !== null
}

// Страница текста закрылась сама, потому что у нового трека нет текста. Как только заиграет трек с текстом,
// она откроется снова в том же виде (поверх полного экрана или обычная). Любое другое закрытие и любое
// открытие стирают эту память: если страницу закрыл ты сам или она вообще не была открыта, сама она не откроется.
let pendingReopen: { fullscreen: boolean } | null = null

export function closeLyricsViewForMissingLyrics(track?: CurrentTrack): void {
    const state = view

    if (!state) return

    const fullscreen = Boolean(state.fullscreen)

    // Над полноэкранным плеером страница уходит так же, как по кнопке текста: обложка встаёт на место в центре, текст
    // растворяется. У нового трека родная обложка могла перерисоваться, поэтому берём её заново, чтобы наша встала точно на неё.
    if (state.fullscreen?.modal.isConnected) {
        const fresh = prepareFullscreen()

        if (fresh) {
            hideNative(fresh)
            state.fullscreen = fresh
        }

        // Пока обложка едет в центр, на ней уже должна быть обложка нового трека, а не старого.
        const layers: string[] = []

        if (track?.coverUrl) layers.push(cssUrl(bigCover(track.coverUrl, 800)), cssUrl(track.coverUrl))
        if (state.fullscreen?.coverImage) layers.push(cssUrl(state.fullscreen.coverImage))
        if (layers.length) state.cover.style.backgroundImage = layers.join(', ')
    }

    closeLyricsView({ toCover: fullscreen })
    pendingReopen = { fullscreen }
}

export function takePendingReopen(): { fullscreen: boolean } | null {
    const pending = pendingReopen

    pendingReopen = null
    return pending
}

export function hasPendingReopen(): boolean {
    return pendingReopen !== null
}

function animationsOff(): boolean {
    return document.documentElement.getAttribute('data-hokensync-anim') === 'off'
}

function canAnimate(element: HTMLElement): boolean {
    return !animationsOff() && typeof element.animate === 'function'
}

function createButton(className: string, icon: string, label: string): HTMLButtonElement {
    const button = document.createElement('button')

    button.type = 'button'
    button.className = className
    button.innerHTML = icon
    button.setAttribute('aria-label', label)

    return button
}

function div(className: string): HTMLDivElement {
    const element = document.createElement('div')

    element.className = className

    return element
}

// Страница занимает всё окно под заголовком PulseSync.
// Над полноэкранным плеером она начинается от самого верха окна, а содержимое отступает на высоту заголовка: её фон лежит
// и под заголовком (он выше по слоям, поэтому кнопки окна остаются доступными). Иначе под заголовком был виден более
// светлый фон окна трека, и шапка отличалась от страницы.
function layout(state: ViewState): void {
    const titleBar = document.querySelector<HTMLElement>(TITLE_BAR_SELECTOR)
    const bottom = titleBar?.getBoundingClientRect().bottom ?? 0
    const offset = bottom > 0 && bottom < 120 ? bottom : 0

    if (state.root.classList.contains('hs-lv-fs')) {
        state.root.style.top = '0px'
        state.root.style.paddingTop = `${offset}px`
        state.root.style.setProperty('--hs-lv-pad', `${offset}px`)
    } else {
        state.root.style.top = `${offset}px`
        state.root.style.paddingTop = ''
        state.root.style.setProperty('--hs-lv-pad', '0px')
    }
}

// Проигрыш и вступление: три точки по очереди наливаются светом и чуть приподнимаются, вся группа медленно «дышит»,
// а в самом конце сжимается и пропадает (как в Spicy Lyrics). Пока проигрыш не идёт, строка свёрнута до нуля.
function createBreak(): HTMLElement {
    const inner = div('hs-lv-break-inner')
    const dots = div('hs-lv-dots')

    for (let index = 0; index < DOTS; index += 1) dots.append(document.createElement('i'))

    inner.append(dots)

    return inner
}

// Подпись под текстом: чей это текст и кто его написал.
function createFooter(lyrics: ViewLyrics): HTMLElement {
    const footer = div('hs-lv-footer')

    if (lyrics.writers.length) {
        const writers = document.createElement('div')

        writers.textContent = t('Авторы: {names}', { names: lyrics.writers.join(', ') })
        footer.append(writers)
    }

    const source = lyrics.origin === 'saved' ? 'HokenSync' : lyrics.origin === 'found' ? 'HokenSync' : t('Яндекс Музыка')
    const provider = document.createElement('div')

    provider.textContent = t('Текст: {source}', { source })

    footer.append(provider)

    return footer
}

function formatClock(seconds: number): string {
    const total = Math.max(0, Math.floor(seconds))

    return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`
}

// Подложка при наведении повторяет ширину самих слов, а не всей колонки: иначе на короткой строке
// она торчала бы далеко вправо. Считаем по прямоугольникам текста в пикселях самого элемента.
function fitHover(text: HTMLElement): void {
    const box = text.getBoundingClientRect()
    const scale = text.offsetWidth > 0 ? box.width / text.offsetWidth : 0

    if (!(scale > 0)) return

    const range = document.createRange()

    range.selectNodeContents(text)

    let left = Number.POSITIVE_INFINITY
    let right = Number.NEGATIVE_INFINITY

    for (const rect of Array.from(range.getClientRects())) {
        if (rect.width <= 0 || rect.height <= 0) continue

        left = Math.min(left, rect.left)
        right = Math.max(right, rect.right)
    }

    if (!(right > left)) {
        text.style.removeProperty('--hs-hover-left')
        text.style.removeProperty('--hs-hover-width')
        return
    }

    text.style.setProperty('--hs-hover-left', `${((left - box.left) / scale).toFixed(1)}px`)
    text.style.setProperty('--hs-hover-width', `${((right - left) / scale).toFixed(1)}px`)
}

function fillList(state: ViewState, entries: ViewEntry[], lyrics: ViewLyrics): void {
    state.list.replaceChildren()
    state.entries = entries
    state.elements = []
    state.wordLines = []
    state.wordAnimator = new WordLyricsAnimator(() => performance.now(), animationsOff)
    state.blur = []
    state.activeIndex = -2
    state.lastWait = ''

    entries.forEach((entry) => {
        const element = document.createElement('div')

        if (entry.kind === 'break' && entry.ending) {
            // Конец песни: ничего не рисуем, но это запись, на которой последняя строка гаснет.
            element.className = 'hs-lv-end'
        } else if (entry.kind === 'break') {
            element.className = 'hs-lv-break'
            element.append(createBreak())
        } else {
            element.className = 'hs-lv-line'

            if (entry.gapBefore) element.classList.add('hs-lv-gap')

            for (const label of entry.labels) {
                const labelEl = div('hs-lv-label')

                labelEl.textContent = tLabel(label)
                element.append(labelEl)
            }

            const text = div('hs-lv-text')

            const wordLine = entry.words?.length ? buildWordLine(element, text, entry.words) : null

            if (wordLine) {
                // Пословная разметка: слова в отдельных элементах, заливаются и подпрыгивают по ходу пения (word-lyrics).
                element.classList.add('hs-lv-words')
                state.wordLines[state.elements.length] = wordLine
            } else {
                text.textContent = entry.text
            }

            element.append(text)

            // Перемотка по строке — только когда у строки есть время (в обычном тексте без таймкодов его нет).
            if (Number.isFinite(entry.start)) {
                element.addEventListener('pointerenter', () => fitHover(text))
                element.addEventListener('click', () => {
                    state.manualScrollAt = Number.NEGATIVE_INFINITY
                    setProgress(entry.start)
                })
            } else {
                element.classList.add('hs-lv-static')
            }
        }

        if (state.wordLines[state.elements.length] === undefined) state.wordLines[state.elements.length] = null

        state.elements.push(element)
        state.list.append(element)
    })

    state.list.append(createFooter(lyrics))
    state.scroll.scrollTop = 0
    state.scrollPos = 0
}

function playbackTime(): number {
    const sample = getPlaybackSample()

    if (!sample) return 0

    return sample.seconds + (sample.playing ? (performance.now() - sample.at) / 1000 : 0)
}

// Текущая строка яркая и крупная, пройденные и будущие — приглушённые и чуть меньше.
function setActive(state: ViewState, index: number): void {
    state.elements.forEach((element, position) => {
        element.classList.toggle('hs-lv-active', position === index)
        element.classList.toggle('hs-lv-past', position < index)
    })

    state.activeIndex = index
}

function updateWait(state: ViewState, index: number, time: number): void {
    const entry = state.entries[index]

    if (!entry || entry.kind !== 'break') return

    // Точки наливаются почти весь проигрыш, а за BREAK_EXIT_SECONDS до строки схлопываются — и исчезают ровно
    // в момент, когда она начинается.
    const pause = entry as BreakEntry
    const exitStart = pause.end - Math.min(BREAK_EXIT_SECONDS, Math.max(pause.end - pause.start, 0) * 0.4)
    const progress = Math.min(Math.max((time - pause.start) / Math.max(exitStart - pause.start, 0.001), 0), 1)
    const ending = time >= exitStart
    const signature = `${index}:${progress.toFixed(3)}:${ending}`

    if (signature === state.lastWait) return

    state.lastWait = signature

    const element = state.elements[index]
    const dots = element.querySelectorAll<HTMLElement>('.hs-lv-dots i')

    // Каждая точка наливается за свою треть проигрыша.
    dots.forEach((dot, dotIndex) => {
        const fill = Math.min(Math.max(progress * DOTS - dotIndex, 0), 1)

        dot.style.setProperty('--hs-dot', fill.toFixed(3))
    })

    element.classList.toggle('hs-lv-ending', ending)
}

// Размытие по месту на экране: строки около середины видимой области чёткие, выше и ниже — тем сильнее размыты,
// чем дальше от неё. Так при ручной прокрутке читается то, что сейчас по центру. Сначала читаем все размеры,
// потом пишем только изменившиеся значения.
function updateBlur(state: ViewState): void {
    const height = state.scroll.clientHeight

    if (height <= 0) return

    const focus = state.scroll.scrollTop + height * FOCUS_POSITION
    const levels = state.elements.map((element) => {
        if (!element.classList.contains('hs-lv-line')) return '0'

        const distance = Math.abs(element.offsetTop + element.offsetHeight / 2 - focus) / height
        const level = Math.min(Math.max((distance - FOCUS_BAND) / BLUR_STEP, 0), BLUR_MAX)

        return (Math.round(level * 10) / 10).toFixed(1)
    })

    levels.forEach((level, position) => {
        if (state.blur[position] === level) return

        state.blur[position] = level
        state.elements[position].style.setProperty('--hs-dist', level)
    })
}

// Время после перемотки: сразу после отпускания ползунка держим то место, куда перемотали (и двигаем его вперёд, пока песня
// играет), пока плеер не сообщит о нём сам. Иначе полоса и строки текста на миг отпрыгивают на старое место (плеер применяет
// перемотку с задержкой, а до этого сообщает старую позицию), а потом перескакивают на новое.
const SEEK_HOLD_MAX_SECONDS = 4

function seekHeldTime(state: ViewState, time: number): number {
    const release = state.seekRelease

    if (!release) return time

    const elapsed = (performance.now() - release.at) / 1000

    // Ждали слишком долго: дальше берём позицию плеера.
    if (elapsed >= SEEK_HOLD_MAX_SECONDS) {
        state.seekRelease = null

        return time
    }

    // Плеер ещё не применил перемотку (сообщает старое место): держим выбранное место на месте. Вперёд его не двигаем:
    // плеер начнёт играть с него только после своей задержки, и «убежавшее» время потом откатывалось бы назад.
    if (Math.abs(time - release.time) > 1.5) return release.time

    // Плеер уже там, но его позиция чуть отстаёт от выбранной (задержка ответа): назад не идём, ждём, пока он догонит.
    if (time < release.time) return release.time

    state.seekRelease = null

    return time
}

// Время для полосы перемотки: пока ползунок тянут — его положение, потом — время после перемотки (см. seekHeldTime).
function clockTime(state: ViewState, time: number): number {
    if (state.seeking !== null) return state.seeking * state.duration

    return time
}

function showVolume(state: ViewState, level: number): void {
    state.volumeLevel = Math.min(1, Math.max(0, level))
    state.volume.style.setProperty('--hs-vol', state.volumeLevel.toFixed(3))
    state.volume.classList.toggle('hs-lv-muted', state.volumeLevel === 0)
    state.volume.classList.toggle('hs-lv-low', state.volumeLevel > 0 && state.volumeLevel < 0.5)
    // Заливка дошла до значка — значок становится тёмным, чтобы его было видно на белом.
    state.volume.classList.toggle('hs-lv-icon-on-fill', state.volumeLevel > 0.14)
}

// Громкость могли поменять и в самом плеере — подхватываем, если ползунок сейчас не тянут.
function syncVolume(state: ViewState): void {
    if (state.volumeDragging) return

    const level = getVolume()

    if (level !== null && Math.abs(level - state.volumeLevel) > 0.002) showVolume(state, level)
}

// Время под обложкой (раз в секунду) и положение полосы перемотки (каждый кадр — полоса идёт плавно).
function updateClock(state: ViewState, time: number): void {
    state.progressValue = state.duration > 0 ? Math.min(Math.max(time / state.duration, 0), 1) : 0

    const clock = `${formatClock(time)}|${state.duration}`

    if (clock === state.lastClock) return

    state.lastClock = clock
    state.clockCurrent.textContent = formatClock(time)
}

// Полоса перемотки — музыкальная волна: пройденная часть бежит синусоидой, пока трек играет, и плавно
// выпрямляется на паузе и пока ползунок тянут; остаток — прямая тусклая линия, между ними — ползунок-черта.
function drawWave(state: ViewState, dt: number): void {
    const canvas = state.wave
    const width = canvas.clientWidth
    const height = canvas.clientHeight

    if (width <= 0 || height <= 0) return

    const ratio = window.devicePixelRatio || 1
    const pixelWidth = Math.round(width * ratio)
    const pixelHeight = Math.round(height * ratio)

    if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
        canvas.width = pixelWidth
        canvas.height = pixelHeight
    }

    const context = canvas.getContext('2d')

    if (!context) return

    // Обычная ровная шкала. Кружок-ползунок плавно появляется только при наведении и перетаскивании.
    const hovered = state.seeking !== null || Boolean(canvas.parentElement?.matches(':hover'))

    state.waveAmp += ((hovered ? 1 : 0) - state.waveAmp) * (1 - Math.exp(-dt * 14))

    const middle = height / 2
    const radius = (state.seeking === null ? THUMB_RADIUS : THUMB_RADIUS + 1.5) * state.waveAmp
    const edge = THUMB_RADIUS + 1.5
    const x = edge + (width - edge * 2) * state.progressValue

    context.setTransform(ratio, 0, 0, ratio, 0, 0)
    context.clearRect(0, 0, width, height)
    context.lineCap = 'round'
    context.lineJoin = 'round'
    context.lineWidth = WAVE_LINE

    if (x < width - edge) {
        context.strokeStyle = 'rgba(255, 255, 255, .22)'
        context.beginPath()
        context.moveTo(x, middle)
        context.lineTo(width - edge, middle)
        context.stroke()
    }

    if (x > edge) {
        context.strokeStyle = '#fff'
        context.beginPath()
        context.moveTo(edge, middle)
        context.lineTo(x, middle)
        context.stroke()
    }

    if (radius < 0.3) return

    context.fillStyle = '#fff'
    context.beginPath()
    context.arc(x, middle, radius, 0, Math.PI * 2)
    context.fill()
}

// Фон как в ChromaSync: обложка на весь экран, чуть размытая и затемнённая. Два слоя: новая обложка
// проявляется поверх старой, старая гаснет — без тёмного провала при смене трека.
function setBackdropArt(backdrop: HTMLElement, art: string): void {
    backdrop.style.setProperty('--hs-lv-art', art)

    const layers = Array.from(backdrop.querySelectorAll<HTMLElement>(':scope > i')).slice(0, 2)

    if (layers.length < 2) return

    const active = layers.find((layer) => layer.classList.contains('hs-lv-art-on')) ?? null

    if (active?.dataset.art === art) return

    const next = layers.find((layer) => layer !== active) ?? layers[0]

    next.style.backgroundImage = art
    next.dataset.art = art
    // Новый слой ложится поверх старого и проявляется.
    backdrop.append(next)
    requestAnimationFrame(() => {
        next.classList.add('hs-lv-art-on')
        active?.classList.remove('hs-lv-art-on')
    })
}

// Куда прокрутить, чтобы текущая строка стояла на своей высоте. Считаем каждый кадр: проигрыши разворачиваются
// и сворачиваются плавно, и строки под ними сдвигаются — прокрутка просто следует за ними.
function desiredScrollTop(state: ViewState): number {
    // На записи «конец песни» (пустой) страница остаётся там, где последняя строка: она просто гаснет.
    let activeIndex = state.activeIndex

    while (activeIndex > 0 && (state.entries[activeIndex] as BreakEntry | undefined)?.ending) activeIndex -= 1

    const target = activeIndex >= 0 ? state.elements[activeIndex] : null

    if (!target) return 0

    const offset = target.getBoundingClientRect().top - state.scroll.getBoundingClientRect().top
    const top = state.scroll.scrollTop + offset - (state.scroll.clientHeight * ACTIVE_LINE_POSITION - target.offsetHeight / 2)
    const max = state.scroll.scrollHeight - state.scroll.clientHeight

    return Math.min(Math.max(0, top), Math.max(0, max))
}

// Плавная автопрокрутка «пружиной»: быстро трогается и мягко доезжает, без рывков встроенного smooth-скролла.
function stepScroll(state: ViewState, dt: number): void {
    if (performance.now() - state.manualScrollAt < MANUAL_SCROLL_PAUSE_MS) {
        state.scrollPos = state.scroll.scrollTop
        return
    }

    const target = desiredScrollTop(state)

    // Прокрутку сдвинули не мы (полоса прокрутки, клавиши): продолжаем от того места, где она сейчас.
    if (Math.abs(state.scroll.scrollTop - state.scrollPos) > 2) state.scrollPos = state.scroll.scrollTop

    const diff = target - state.scrollPos

    if (Math.abs(diff) < 0.5) return

    state.scrollPos = animationsOff() ? target : state.scrollPos + diff * (1 - Math.exp(-dt * SCROLL_STIFFNESS))
    state.scroll.scrollTop = state.scrollPos
}

// Замер кадров страницы текста: раз в 5 секунд в консоль (режим отладки) одной строкой, чтобы видеть, где именно лаги:
// в самом кадре (JS), в отрисовке браузера (интервалы между кадрами при малом JS) или в позиции песни (скачки назад).
const perf = { since: 0, frames: 0, interval: 0, maxInterval: 0, slow: 0, js: 0, maxJs: 0, reads: 0, jumps: 0, maxJump: 0, lastTime: -1, events: 0 }

// Отдельное событие (скачок позиции назад, долгий кадр): сразу в консоль с состоянием остановки после трека.
// Не больше 30 за открытие страницы, чтобы не засорять консоль.
function perfEvent(text: string): void {
    if (perf.events >= 30) return

    perf.events += 1
    dlog(`[HokenSync PERF] ${text}; остановка после трека: ${isStopArmed() ? 'включена' : 'выключена'}`)
}

function reportPerf(now: number): void {
    if (perf.since === 0) perf.since = now

    if (now - perf.since < 5000) return

    if (perf.frames > 0) {
        const seconds = (now - perf.since) / 1000

        dlog(
            `[HokenSync PERF] за ${seconds.toFixed(1)} с: кадров ${perf.frames} (${(perf.frames / seconds).toFixed(0)} к/с), интервал ср. ${(perf.interval / perf.frames).toFixed(1)} мс, макс ${perf.maxInterval.toFixed(0)} мс, дольше 50 мс: ${perf.slow}; JS в кадре ср. ${(perf.js / perf.frames).toFixed(2)} мс, макс ${perf.maxJs.toFixed(1)} мс (из них чтения ${(perf.reads / perf.frames).toFixed(2)} мс); скачков позиции назад: ${perf.jumps}, макс ${perf.maxJump.toFixed(0)} мс; остановка после трека: ${isStopArmed() ? 'включена' : 'выключена'}`,
        )
    }

    Object.assign(perf, { since: now, frames: 0, interval: 0, maxInterval: 0, slow: 0, js: 0, maxJs: 0, reads: 0, jumps: 0, maxJump: 0 })
}

function tick(state: ViewState): void {
    if (view !== state) return

    state.frame = requestAnimationFrame(() => tick(state))

    // Полноэкранный плеер закрылся под нами: страница ему больше не нужна, мягко гаснем.
    if (state.fullscreen && !state.fullscreen.modal.isConnected) {
        state.fullscreen = null
        state.root.classList.add('hs-lv-fade')
        closeLyricsView()
        return
    }

    const now = performance.now()
    const interval = now - state.lastFrameAt
    const dt = Math.min(Math.max(interval / 1000, 0), 0.1)

    state.lastFrameAt = now

    if (interval > 0 && interval < 1000) {
        perf.frames += 1
        perf.interval += interval
        perf.maxInterval = Math.max(perf.maxInterval, interval)
        if (interval > 50) perf.slow += 1
        if (interval > 80) perfEvent(`кадр занял ${interval.toFixed(0)} мс`)
    }

    // Трек сменился: берём текст нового. Проверка в кадре дешёвая (id из уже полученного состояния плеера).
    const track = getCurrentTrack()

    if (track && String(track.id) !== state.trackId) {
        void reloadForTrack(state, track)
    }

    const time = seekHeldTime(state, playbackTime())
    const index = findActiveIndex(state.entries, time)

    // Позиция песни не должна идти назад: скачок назад на десятки миллисекунд даёт дёрганье строк.
    if (perf.lastTime >= 0 && time < perf.lastTime - 0.03 && time > perf.lastTime - 2) {
        perf.jumps += 1
        perf.maxJump = Math.max(perf.maxJump, (perf.lastTime - time) * 1000)
        perfEvent(`позиция песни ушла назад на ${((perf.lastTime - time) * 1000).toFixed(0)} мс (${perf.lastTime.toFixed(2)} → ${time.toFixed(2)} с)`)
    }

    perf.lastTime = time

    if (index !== state.activeIndex) setActive(state, index)

    // Сначала всё, что читает раскладку (прокрутка, размытие по месту, размеры холста), пока записи этого кадра её не
    // испортили. Раньше чтения шли после записей стилей: браузер пересчитывал раскладку прямо посреди кадра, а потом ещё
    // раз при отрисовке, и на длинных строках это давало лаги («Forced reflow» в консоли).
    // Положение ползунка считаем до отрисовки волны (раньше волна рисовалась по значению прошлого кадра).
    state.progressValue = state.duration > 0 ? Math.min(Math.max(clockTime(state, time) / state.duration, 0), 1) : 0

    const readsStart = performance.now()

    stepScroll(state, dt)
    updateBlur(state)
    drawWave(state, dt)
    perf.reads += performance.now() - readsStart

    // Дальше только записи.
    updateWait(state, index, time)
    // Слова: заливка, подъём и свечение считаются по позиции песни в миллисекундах.
    state.wordAnimator.frame(state.wordLines, time * 1000)
    updateClock(state, clockTime(state, time))
    syncVolume(state)
    state.root.classList.toggle('hs-lv-playing', isPlaying())
    updateRepeat(state)
    updateStop(state)
    syncLike(state)

    const spent = performance.now() - now

    perf.js += spent
    perf.maxJs = Math.max(perf.maxJs, spent)
    reportPerf(now)
}

// До какого момента гаснет старый трек при переключении и какой трек сейчас нарисован в списке строк.
let switchUntil = 0
let shownTrackId = ''

async function reloadForTrack(state: ViewState, track: CurrentTrack): Promise<void> {
    const token = ++state.loadToken
    // Сменился трек: старый текст, название и обложка сначала мягко гаснут, потом появляются новые.
    const switching = state.entries.length > 0 && state.trackId !== String(track.id) && !animationsOff()

    // Пока грузим текст нового трека, не запрашиваем его повторно каждый кадр.
    state.trackId = String(track.id)
    state.albumId = track.albumId ?? ''

    if (switching) {
        state.root.classList.add('hs-lv-switching')
        switchUntil = performance.now() + SWITCH_OUT_MS
    }

    const lyrics = await resolveViewLyrics(track)
    // Повторная загрузка того же трека (её запускает проверка кнопки текста) тоже ждёт, пока старое догаснет,
    // и сама снимает затемнение. Раньше она обрывала первую загрузку, затемнение оставалось навсегда и окно было пустым.
    const wait = switchUntil - performance.now()

    if (wait > 0) await delay(wait)

    if (view !== state || token !== state.loadToken) return

    if (!lyrics) {
        state.root.classList.remove('hs-lv-switching')
        closeLyricsViewForMissingLyrics(track)
        return
    }

    showTrack(state, track, lyrics)

    if (state.root.classList.contains('hs-lv-switching')) {
        requestAnimationFrame(() => {
            if (view === state && token === state.loadToken) state.root.classList.remove('hs-lv-switching')
        })
    }
}

function bigCover(url: string, size: number): string {
    return url.replace('300x300', `${size}x${size}`)
}

function cssUrl(url: string): string {
    return `url("${url.replace(/"/g, '%22')}")`
}

function setLiked(state: ViewState, liked: boolean): void {
    state.liked = liked
    state.likeButton.classList.toggle('hs-lv-liked', liked)
}

// Родные кнопки плеера Яндекс Музыки внизу окна. Лирикс нажимает именно их: тогда сам Яндекс показывает свою плашку
// («добавлено в Мне нравится» и т.п.) и сам меняет состояние, а у SDK PulseSync лайк без альбома трека падает.
const NATIVE_LIKE_BUTTON = 'section[data-test-id="PLAYERBAR_DESKTOP"] [data-test-id="LIKE_BUTTON"]'
const NATIVE_REPEAT_BUTTON = 'section[data-test-id="PLAYERBAR_DESKTOP"] [data-test-id^="REPEAT_BUTTON"]'

function nativeLikeButton(): HTMLElement | null {
    return document.querySelector<HTMLElement>(NATIVE_LIKE_BUTTON)
}

// Состояние «нравится» берём с родной кнопки (aria-pressed); раз в 0,4 с и по требованию.
function syncLike(state: ViewState, force = false): void {
    const now = performance.now()

    if (!force && now - state.likeCheckedAt < 400) return

    state.likeCheckedAt = now

    const native = nativeLikeButton()

    if (native) {
        const liked = native.getAttribute('aria-pressed') === 'true'

        if (liked !== state.liked) setLiked(state, liked)
    }
}

async function refreshLike(state: ViewState): Promise<void> {
    if (nativeLikeButton()) {
        syncLike(state, true)

        return
    }

    const trackId = state.trackId
    const liked = await isTrackLiked(trackId, state.albumId)

    if (view === state && state.trackId === trackId) setLiked(state, liked)
}

// Кнопка «остановить после трека»: горит, пока остановка включена.
function updateStop(state: ViewState): void {
    const on = isStopArmed()

    if (state.stopButton.dataset.on === String(on)) return

    state.stopButton.dataset.on = String(on)
    state.stopButton.classList.toggle('hs-lv-armed', on)

    const label = on ? t('Остановка после трека включена. Нажми, чтобы отменить') : t('Остановить после этого трека')

    // Подсказку-title не ставим: стандартная выглядит чужой, название кнопки лежит в aria-label.
    state.stopButton.setAttribute('aria-label', label)
}

// Кнопка повтора: нет → весь плейлист → одна песня → нет (как в плеере Яндекс Музыки).
const REPEAT_ORDER = ['none', 'all', 'one']

function updateRepeat(state: ViewState): void {
    const mode = getRepeatMode() ?? 'none'
    const button = state.repeatButton

    if (button.dataset.mode === mode) return

    button.dataset.mode = mode
    button.classList.toggle('hs-lv-on', mode !== 'none')
    button.innerHTML = mode === 'one' ? ICONS.repeatOne : ICONS.repeat

    const label = mode === 'one' ? t('Повтор песни') : mode === 'all' ? t('Повтор плейлиста') : t('Повтор выключен')

    button.setAttribute('aria-label', label)
}

// Название — ссылка на песню в альбоме.
function renderTitle(element: HTMLElement, track: CurrentTrack): void {
    const link = document.createElement('span')

    link.className = 'hs-lv-title-link'
    link.append(track.baseTitle || track.title)

    link.dataset.trackId = track.id
    link.dataset.albumId = track.albumId ?? ''
    element.replaceChildren(link)

    // Пометка к названию («Live At …», «Remix») стоит рядом с названием, но не внутри ссылки: сама по себе не нажимается.
    if (track.version) {
        const version = document.createElement('span')

        version.className = 'hs-lv-title-version'
        version.textContent = track.version
        element.append(version)
    }
}

// Авторы через запятую, каждый — ссылка на свою страницу.
function renderArtists(element: HTMLElement, track: CurrentTrack): void {
    const list = track.artists?.length ? track.artists : track.artist ? [{ id: track.artistId, name: track.artist }] : []

    element.replaceChildren()

    list.forEach((artist, index) => {
        if (index > 0) element.append(', ')

        const link = document.createElement('span')

        link.className = 'hs-lv-artist-link'
        link.textContent = artist.name
        link.dataset.artistId = artist.id ?? ''
        element.append(link)
    })
}

function showTrack(state: ViewState, track: CurrentTrack, lyrics: ViewLyrics): void {
    const sameTrack = shownTrackId === lyrics.trackId && state.entries.length > 0

    state.trackId = lyrics.trackId
    shownTrackId = lyrics.trackId
    state.duration = track.duration ?? 0
    state.lastClock = ''
    renderTitle(state.titleEl, track)
    renderArtists(state.artistEl, track)
    state.clockTotal.textContent = formatClock(state.duration)

    // Под большой обложкой лежит та, что уже загружена (родная из полного плеера): пока большая грузится,
    // вместо неё не мелькает пустой квадрат.
    const layers: string[] = []

    if (track.coverUrl) layers.push(cssUrl(bigCover(track.coverUrl, 800)), cssUrl(track.coverUrl))
    if (state.fullscreen?.coverImage) layers.push(cssUrl(state.fullscreen.coverImage))

    state.cover.style.backgroundImage = layers.join(', ')
    setBackdropArt(state.backdrop, track.coverUrl ? cssUrl(bigCover(track.coverUrl, 800)) : 'none')

    const scrollBefore = state.scroll.scrollTop

    const entries = lyrics.synced ? buildViewEntries(lyrics.lrc, lyrics.sections, track.duration) : buildPlainEntries(lyrics.lrc)

    if (lyrics.synced) {
        attachWords(entries, lyrics.words)

        if (lyrics.words?.length) {
            const lines = entries.filter((entry) => entry.kind === 'line')

            dlog(
                `[HokenSync] Слова: подключены к ${lines.filter((entry) => entry.kind === 'line' && entry.words).length} из ${lines.length} строк (в разметке ${lyrics.words.length} строк)`,
            )

            if (isDebugEnabled()) for (const row of describeWordAlignment(entries)) dlog(`[HokenSync WORDS] ${row}`)
        }
    }

    fillList(state, entries, lyrics)

    // Тот же трек (например, после сохранения правок): остаёмся на месте, без прыжка наверх.
    if (sameTrack) {
        state.scroll.scrollTop = scrollBefore
        state.scrollPos = scrollBefore
    } else {
        // Новый текст сразу стоит на нужной строке, без проезда с самого верха.
        setActive(state, findActiveIndex(state.entries, playbackTime()))
        state.scrollPos = desiredScrollTop(state)
        state.scroll.scrollTop = state.scrollPos
        state.scrollPos = state.scroll.scrollTop
    }

    setLiked(state, false)
    void refreshLike(state)
}

// Заново читает текст текущего трека (например, после сохранения правок). Если текста не осталось, страница закрывается.
export async function refreshLyricsView(): Promise<void> {
    const state = view
    const track = getCurrentTrack()

    if (!state || !track) return

    await reloadForTrack(state, track)
}

// Полное окно трека (полноэкранный плеер Яндекс Музыки) лежит поверх всего приложения. Чтобы наша страница открылась
// над ним, берём слой этого окна и становимся на один выше. null — окно не найдено.
export function fullscreenPlayerZIndex(): number | null {
    const modal = document.querySelector(FULLSCREEN_MODAL)
    let highest: number | null = null

    for (let element: Element | null = modal; element && element !== document.documentElement; element = element.parentElement) {
        const value = Number.parseInt(getComputedStyle(element).zIndex, 10)

        if (Number.isFinite(value) && (highest === null || value > highest)) highest = value
    }

    return highest === null ? null : highest + 1
}

// --- Полноэкранный плеер ---

function area(rect: DOMRect): number {
    return Math.max(rect.width, 0) * Math.max(rect.height, 0)
}

// Родная обложка — самая большая квадратная картинка окна (фон окна во всю ширину и не квадратный, его не берём).
// Прячем не саму картинку, а её обёртку того же размера: у обёртки бывают тень и скругление.
function findNativeCover(modal: HTMLElement): { element: HTMLElement; image: string } | null {
    let best: HTMLImageElement | null = null
    let bestArea = 0

    modal.querySelectorAll<HTMLImageElement>('img').forEach((image) => {
        const rect = image.getBoundingClientRect()
        const square = Math.abs(rect.width - rect.height) <= rect.width * 0.08

        if (rect.width < 96 || !square || rect.width > window.innerWidth * 0.9) return

        if (area(rect) > bestArea) {
            best = image
            bestArea = area(rect)
        }
    })

    const image = best as HTMLImageElement | null

    if (!image) return null

    const imageRect = image.getBoundingClientRect()
    let element: HTMLElement = image

    for (let parent = image.parentElement; parent && parent !== modal; parent = parent.parentElement) {
        const rect = parent.getBoundingClientRect()

        if (Math.abs(rect.width - imageRect.width) > 6 || Math.abs(rect.height - imageRect.height) > 6) break

        element = parent
    }

    return { element, image: image.currentSrc || image.src }
}

// Прячем всё содержимое окна, кроме его фона: большие (во всё окно) слои оставляем и смотрим внутрь них,
// всё поменьше — обложку, подписи, кнопки — плавно гасим. Фон окна остаётся, поэтому подмены не видно.
function collectNativeContent(modal: HTMLElement): HTMLElement[] {
    const modalArea = area(modal.getBoundingClientRect())
    const result: HTMLElement[] = []

    const visit = (parent: Element, depth: number): void => {
        for (const child of Array.from(parent.children)) {
            if (!(child instanceof HTMLElement) || child.id === ROOT_ID) continue

            const rect = child.getBoundingClientRect()

            if (rect.width <= 0 || rect.height <= 0) continue

            if (area(rect) >= modalArea * 0.7) {
                if (depth < 8 && child.children.length) visit(child, depth + 1)
            } else {
                result.push(child)
            }
        }
    }

    if (modalArea > 0) visit(modal, 0)

    return result
}

function clearNativeMarks(): void {
    document.querySelectorAll(`[${FS_HIDDEN_ATTRIBUTE}]`).forEach((element) => element.removeAttribute(FS_HIDDEN_ATTRIBUTE))
    document.querySelectorAll(`[${FS_COVER_ATTRIBUTE}]`).forEach((element) => element.removeAttribute(FS_COVER_ATTRIBUTE))
}

function prepareFullscreen(): FullscreenContext | null {
    const modal = document.querySelector<HTMLElement>(FULLSCREEN_MODAL)

    if (!modal) return null

    const cover = findNativeCover(modal)

    return { modal, cover: cover?.element ?? null, coverImage: cover?.image ?? '', hidden: collectNativeContent(modal) }
}

function hideNative(context: FullscreenContext): void {
    context.cover?.setAttribute(FS_COVER_ATTRIBUTE, '')
    context.hidden.forEach((element) => element.setAttribute(FS_HIDDEN_ATTRIBUTE, '1'))
}

// Родное содержимое проявляется обратно, метки снимаем, когда анимация закончилась.
function revealNative(context: FullscreenContext): void {
    context.hidden.forEach((element) => element.setAttribute(FS_HIDDEN_ATTRIBUTE, '0'))
    window.setTimeout(() => {
        if (view?.fullscreen) return

        context.hidden.forEach((element) => {
            if (element.getAttribute(FS_HIDDEN_ATTRIBUTE) === '0') element.removeAttribute(FS_HIDDEN_ATTRIBUTE)
        })
    }, 450)
}

// Сдвиг и масштаб, которые ставят нашу обложку ровно на место родной.
function coverTransform(from: DOMRect, to: DOMRect): string {
    const dx = from.left + from.width / 2 - (to.left + to.width / 2)
    const dy = from.top + from.height / 2 - (to.top + to.height / 2)
    const scale = to.width > 0 ? from.width / to.width : 1

    return `translate(${dx.toFixed(1)}px, ${dy.toFixed(1)}px) scale(${scale.toFixed(4)})`
}

function nativeRadius(context: FullscreenContext, from: DOMRect, to: DOMRect): string | null {
    if (!context.cover) return null

    const radius = Number.parseFloat(getComputedStyle(context.cover).borderTopLeftRadius)
    const scale = to.width > 0 ? from.width / to.width : 1

    return Number.isFinite(radius) && scale > 0 ? `${(radius / scale).toFixed(1)}px` : null
}

function playFullscreenEntrance(state: ViewState, context: FullscreenContext): void {
    const from = context.cover?.getBoundingClientRect()
    const to = state.cover.getBoundingClientRect()

    hideNative(context)

    // Свой фон из обложки проявляется поверх сплошного фона окна трека, пока обложка едет.
    requestAnimationFrame(() => requestAnimationFrame(() => state.root.classList.remove('hs-lv-fs-bg')))

    if (!canAnimate(state.cover)) return

    if (from && from.width > 0 && to.width > 0) {
        const radius = nativeRadius(context, from, to)
        const start: Keyframe = { transform: coverTransform(from, to) }

        if (radius) start.borderRadius = radius

        state.cover.animate([start, { transform: 'none' }], { duration: FS_MOVE_MS, easing: FS_EASING })
    } else {
        state.cover.animate([{ opacity: 0, transform: 'scale(.94)' }, { opacity: 1, transform: 'none' }], { duration: 420, easing: OUT_EASING })
    }

    // Подписи и кнопки под обложкой проявляются, когда она уже почти на месте; текст выезжает справа следом за ней.
    for (const element of state.details) {
        element.animate([{ opacity: 0, transform: 'translateY(10px)' }, { opacity: 1, transform: 'none' }], {
            duration: 420,
            delay: FS_MOVE_MS * 0.45,
            easing: OUT_EASING,
            fill: 'backwards',
        })
    }

    // Текст появляется, когда обложка уже почти доехала, и выезжает справа, а не из-под обложки: раньше он начинал
    // проявляться поверх ещё едущей обложки. will-change на время анимации — чтобы тяжёлый столбец строк не рывком.
    state.right.style.willChange = 'opacity, transform'

    const reveal = state.right.animate([{ opacity: 0, transform: 'translateX(3%)' }, { opacity: 1, transform: 'none' }], {
        duration: FS_MOVE_MS * 0.7,
        delay: FS_MOVE_MS * 0.4,
        easing: OUT_EASING,
        fill: 'backwards',
    })
    const clearHint = (): void => {
        state.right.style.willChange = ''
    }

    reveal.finished.then(clearHint, clearHint)

    state.close.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 300, delay: FS_MOVE_MS * 0.5, fill: 'backwards' })
}

// --- Открытие и закрытие ---

export async function openLyricsView(options: { zIndex?: number; fullscreen?: boolean } = {}): Promise<boolean> {
    pendingReopen = null

    if (view) return true

    const track = getCurrentTrack()

    if (!track) return false

    const lyrics = await resolveViewLyrics(track)

    if (!lyrics || view) return Boolean(view)

    mount(track, lyrics, options)

    if (!options.fullscreen && view) void attachFullscreen(view)

    return true
}

function nextFrame(): Promise<number> {
    return new Promise((resolve) => requestAnimationFrame(resolve))
}

function delay(ms: number): Promise<void> {
    return new Promise((resolve) => window.setTimeout(resolve, ms))
}

// Что в плеере внизу открывает полноэкранный плеер: кнопка полного экрана или обложка трека (не ссылка).
function findFullscreenOpener(): HTMLElement | null {
    const bar = document.querySelector<HTMLElement>(PLAYER_BAR_ROOT)

    if (!bar) return null

    const byTestId = bar.querySelector<HTMLElement>('[data-test-id*="FULLSCREEN"]')

    if (byTestId) return byTestId.closest<HTMLElement>('button, [role="button"]') ?? byTestId

    for (const use of Array.from(bar.querySelectorAll('use'))) {
        const href = (use.getAttribute('href') ?? use.getAttribute('xlink:href') ?? '').toLowerCase()
        const button = href.includes('fullscreen') ? use.closest<HTMLElement>('button, [role="button"]') : null

        if (button) return button
    }

    for (const element of Array.from(bar.querySelectorAll<HTMLElement>('[data-test-id*="COVER"], [class*="_cover"]'))) {
        if (element.closest('a[href]')) continue

        return element.closest<HTMLElement>('button, [role="button"]') ?? element
    }

    return null
}

async function waitForModal(timeout: number): Promise<HTMLElement | null> {
    const until = performance.now() + timeout

    while (performance.now() < until) {
        const modal = document.querySelector<HTMLElement>(FULLSCREEN_MODAL)

        if (modal) return modal

        await nextFrame()
    }

    return null
}

// Ждём, пока окно трека доиграет свою анимацию открытия: окно и обложка в нём несколько кадров не двигаются.
async function waitUntilSettled(modal: HTMLElement, timeout: number): Promise<void> {
    const started = performance.now()
    let last = ''
    let same = 0

    while (performance.now() - started < timeout) {
        await nextFrame()

        const rects = [modal, findNativeCover(modal)?.element ?? null].map((element) => {
            const rect = element?.getBoundingClientRect()

            return rect ? `${Math.round(rect.left)}:${Math.round(rect.top)}:${Math.round(rect.width)}:${Math.round(rect.height)}` : '-'
        })
        const key = rects.join('|')

        same = key === last ? same + 1 : 0
        last = key

        if (same >= 4 && performance.now() - started > 250) return
    }
}

// Текст открыли из плеера внизу: как в Яндекс Музыке, под ним сразу (незаметно) открываем окно трека. Тогда кнопка
// текста возвращает к обложке в полном экране, а «свернуть» закрывает и то и другое. Свой фон страницы плотный,
// поэтому, как открывается окно трека, не видно. Не нашли, как его открыть, — остаёмся обычной страницей.
async function attachFullscreen(state: ViewState): Promise<void> {
    if (state.fullscreen || state.transitioning) return

    const opener = findFullscreenOpener()

    if (!opener) {
        dwarn('[HokenSync] Не нашли, как открыть полноэкранный плеер: текст открыт обычной страницей')
        return
    }

    const previousZ = state.root.style.zIndex
    const fail = () => {
        state.transitioning = false
        state.root.style.zIndex = previousZ
    }

    state.transitioning = true
    state.root.style.zIndex = String(TOP_LAYER)
    opener.click()

    const modal = await waitForModal(FULLSCREEN_WAIT_MS)

    if (view !== state) return
    if (!modal) return fail()

    await waitUntilSettled(modal, 900)

    if (view !== state) return

    const context = prepareFullscreen()

    if (!context) return fail()

    hideNative(context)
    state.fullscreen = context
    state.root.classList.add('hs-lv-fs')
    state.root.style.zIndex = String(fullscreenPlayerZIndex() ?? TOP_LAYER)
    layout(state)
    state.transitioning = false
}

// «Свернуть» сверху: закрывает и текст, и окно трека под ним — страница просто гаснет, окно закрывается под ней.
function closeEverything(state: ViewState): void {
    if (state.transitioning) return

    const fullscreen = state.fullscreen
    const button = fullscreen?.modal.isConnected
        ? fullscreen.modal.querySelector<HTMLElement>(FULLSCREEN_CLOSE_BUTTON) ?? document.querySelector<HTMLElement>(FULLSCREEN_CLOSE_BUTTON)
        : null

    if (!fullscreen || !button) {
        closeLyricsView()
        return
    }

    state.fullscreen = null
    state.root.classList.add('hs-lv-fade')
    button.click()
    closeLyricsView()

    // Если окно трека осталось в разметке, снимаем с него наши метки, когда оно уже закрылось.
    window.setTimeout(() => {
        if (!view?.fullscreen) clearNativeMarks()
    }, 700)
}

function setRaisedStyle(state: ViewState, element: HTMLElement, name: string, value: string, priority = ''): void {
    let entry = state.raised.find((item) => item.element === element)

    if (!entry) {
        entry = { element, props: [] }
        state.raised.push(entry)
    }

    if (!entry.props.some(([prop]) => prop === name)) entry.props.push([name, element.style.getPropertyValue(name)])

    element.style.setProperty(name, value, priority)
}

function restoreRaised(state: ViewState): void {
    cancelAnimationFrame(state.popupFrame)
    state.raised.forEach(({ element, props }) => {
        props.forEach(([name, value]) => {
            if (value) element.style.setProperty(name, value)
            else element.style.removeProperty(name)
        })
    })
    state.raised = []
}

// Само меню внутри найденного блока: первый видимый элемент с fixed/absolute (его и двигаем к нашей кнопке).
// Сам блок меню внутри всплывающего слоя. Слой Яндекса часто растянут на всё окно (прозрачная подложка), и двигать его
// нельзя: поэтому блоки крупнее половины экрана пропускаем и берём настоящее меню.
function popupBox(popup: HTMLElement): HTMLElement {
    const limit = window.innerWidth * window.innerHeight * 0.5
    const candidates = [popup, ...Array.from(popup.querySelectorAll<HTMLElement>('*'))]
    const fits = (rect: DOMRect, minWidth: number, minHeight: number): boolean =>
        rect.width > minWidth && rect.height > minHeight && rect.width * rect.height <= limit

    for (const element of candidates) {
        const position = getComputedStyle(element).position

        if ((position === 'fixed' || position === 'absolute') && fits(element.getBoundingClientRect(), 40, 40)) return element
    }

    // Меню без своего позиционирования (его ставит родитель): берём первый подходящий по размеру блок.
    for (const element of candidates) {
        if (fits(element.getBoundingClientRect(), 120, 80)) return element
    }

    return popup
}

// Меню «…» Яндекс Музыки рисуется внутри слоя самого приложения, а он лежит под страницей текста. Пока меню открыто,
// поднимаем этот слой над страницей, но делаем невидимым (visibility: hidden) — видимым и кликабельным остаётся
// только само меню, а остальной интерфейс не вылезает поверх. Меню переносим к нашей кнопке «…». Закрылось — всё
// возвращаем как было. Меню, которые уже были на странице до нажатия, не трогаем.
// Видимые всплывающие блоки в момент нажатия «…». Их не считаем меню: среди них бывают постоянные
// части интерфейса с похожими классами, и из-за них «…» не открывалось, а Esc закрывал полный экран.
let menuBaseline: Set<HTMLElement> | null = null

// Блок реально виден: у закрытого меню Яндекс Музыка оставляет в разметке размеры, но прячет его прозрачностью или visibility.
function isRendered(element: HTMLElement): boolean {
    const check = (element as HTMLElement & { checkVisibility?: (options?: { checkOpacity?: boolean; checkVisibilityCSS?: boolean }) => boolean }).checkVisibility

    return typeof check === 'function' ? check.call(element, { checkOpacity: true, checkVisibilityCSS: true }) : true
}

function menuShown(element: HTMLElement): boolean {
    if (!element.isConnected) return false

    const box = popupBox(element)
    const rect = box.getBoundingClientRect()

    return rect.width > 120 && rect.height > 80 && isRendered(box)
}

// Меню, открытое нашей кнопкой «…»: видимый блок, которого не было видно до нажатия.
function findOpenMenu(state: ViewState): HTMLElement | null {
    const baseline = menuBaseline

    if (!baseline) return null

    return (
        Array.from(document.querySelectorAll<HTMLElement>(POPUP_SELECTOR)).find(
            (element) => !baseline.has(element) && !state.root.contains(element) && menuShown(element),
        ) ?? null
    )
}

type AppRouter = { push: (url: string) => unknown }

let cachedRouter: AppRouter | null = null

function isRouter(value: unknown): value is AppRouter {
    if (!value || typeof value !== 'object') return false

    const router = value as Record<string, unknown>

    return typeof router.push === 'function' && typeof router.replace === 'function' && typeof router.prefetch === 'function'
}

// Роутер Яндекс Музыки (Next.js) наружу не выставлен. Берём его из React: от любого элемента интерфейса
// идём вверх по дереву компонентов и ищем контекст, в котором лежит объект с push/replace/prefetch.
// Так сама ЯМ переходит по своим ссылкам: без перезагрузки и без остановки музыки.
type FiberNode = {
    memoizedProps?: { value?: unknown; router?: unknown } | null
    child?: FiberNode | null
    sibling?: FiberNode | null
    current?: FiberNode | null
}

function routerFrom(node: FiberNode): AppRouter | null {
    const props = node.memoizedProps

    if (!props || typeof props !== 'object') return null

    const value = props.value

    if (isRouter(value)) return value
    if (value && typeof value === 'object' && isRouter((value as { router?: unknown }).router)) return (value as { router: AppRouter }).router
    if (isRouter(props.router)) return props.router

    return null
}

// Корни React на странице: элементы, в которые смонтировано приложение.
function reactRoots(): FiberNode[] {
    const candidates = [document.documentElement, document.body, ...Array.from(document.body?.children ?? [])]
    const roots: FiberNode[] = []

    for (const candidate of candidates) {
        if (!candidate) continue

        const key = Object.keys(candidate).find((name) => name.startsWith('__reactContainer$'))
        const root = key ? ((candidate as unknown as Record<string, unknown>)[key] as FiberNode | null) : null

        if (root) roots.push(root.child === undefined && root.current ? root.current : root)
    }

    return roots
}

function findAppRouter(): AppRouter | null {
    if (cachedRouter) return cachedRouter

    const fromWindow = (window as unknown as { next?: { router?: unknown } }).next?.router

    if (isRouter(fromWindow)) return (cachedRouter = fromWindow)

    const starts = [
        document.querySelector('section[data-test-id="PLAYERBAR_DESKTOP"]'),
        document.querySelector('aside[data-test-id="NAVBAR"]'),
        document.querySelector('a[href^="/"]'),
        document.querySelector('main'),
    ]

    for (const start of starts) {
        if (!start) continue

        const key = Object.keys(start).find((name) => name.startsWith('__reactFiber$'))
        let fiber = key ? (start as unknown as Record<string, unknown>)[key] : null

        for (let depth = 0; fiber && depth < 400; depth++) {
            const node = fiber as { memoizedProps?: { value?: unknown; router?: unknown }; return?: unknown }
            const value = node.memoizedProps?.value

            if (isRouter(value)) return (cachedRouter = value)
            if (value && typeof value === 'object' && isRouter((value as { router?: unknown }).router)) {
                return (cachedRouter = (value as { router: AppRouter }).router)
            }
            if (isRouter(node.memoizedProps?.router)) return (cachedRouter = node.memoizedProps!.router as AppRouter)

            fiber = node.return
        }
    }

    // Снизу вверх не нашли — идём от корня приложения вниз: провайдер роутера стоит у самого корня,
    // и до него может быть больше 400 уровней от кнопок плеера. Обход один раз, дальше роутер в кэше.
    for (const root of reactRoots()) {
        const queue: FiberNode[] = [root]

        for (let index = 0; index < queue.length && index < 60000; index++) {
            const node = queue[index]!
            const found = routerFrom(node)

            if (found) return (cachedRouter = found)
            if (node.child) queue.push(node.child)
            if (node.sibling) queue.push(node.sibling)
        }
    }

    return null
}

// Переход внутри Яндекс Музыки без перезагрузки. Аддон изолирован: роутер ЯМ обычно не виден, а скрипты
// на страницу PulseSync добавлять запрещает. Поэтому основной путь — клик по ссылке ЯМ (openYandexPage), это — запасной.
// Перезагрузку не делаем — она остановит музыку.
function navigateInApp(path: string): void {
    const router = findAppRouter()

    if (router) {
        try {
            router.push(path)
            dlog('[HokenSync] Переход через роутер ЯМ:', path)
            return
        } catch (error) {
            cachedRouter = null
            dwarn('[HokenSync] Роутер ЯМ не сработал:', error)
        }
    }

    const links = Array.from(document.querySelectorAll<HTMLAnchorElement>('[data-test-id="PLAYERBAR_DESKTOP"] a[href]'))
        .map((link) => `${link.textContent?.trim() ?? ''} → ${link.getAttribute('href') ?? ''}`)
        .slice(0, 12)

    dwarn('[HokenSync] Перейти некуда: на странице нет ссылки ЯМ на ' + path + '. Ссылки в нижнем плеере: ' + JSON.stringify(links))
}

// Открыть страницу ЯМ (автора или трека в альбоме). Закрываем страницу текста и полный экран, потом нажимаем ссылку,
// которая уже есть в интерфейсе (например, в нижнем плеере). Такой ссылки нет — переходим сами.
let lastNavigation = -Infinity

function openYandexPage(path: string, kind: string, matches: (href: string) => boolean, name: string): void {
    const wanted = name.trim().toLowerCase()

    const findLink = (): HTMLAnchorElement | undefined => {
        const links = Array.from(document.querySelectorAll<HTMLAnchorElement>('a[href]')).filter(
            (link) => !link.closest('[id^="hokensync"]'),
        )
        const exact = links.find((link) => matches(link.getAttribute('href') ?? ''))

        if (exact) return exact
        if (!wanted) return undefined

        const bar = document.querySelector('[data-test-id="PLAYERBAR_DESKTOP"]')
        const named = links.filter((link) => link.textContent?.trim().toLowerCase() === wanted)

        return (
            named.find((link) => bar?.contains(link) && (link.getAttribute('href') ?? '').includes(kind)) ??
            named.find((link) => (link.getAttribute('href') ?? '').includes(kind)) ??
            named.find((link) => bar?.contains(link))
        )
    }

    if (!path && !findLink()) {
        dwarn('[HokenSync] Некуда переходить: нет id и нет ссылки', kind, name)
        return
    }

    if (performance.now() - lastNavigation < 1500) return

    lastNavigation = performance.now()

    // Окно трека под страницей текста есть не всегда: если его нет, переходить можно сразу, ждать нечего.
    const hadModal = document.querySelector(FULLSCREEN_MODAL) !== null

    closeLyricsView()
    document.querySelector<HTMLElement>(FULLSCREEN_CLOSE_BUTTON)?.click()

    // Пока страница уезжает, следующие нажатия (второй клик двойного) не пропускаем в ЯМ: иначе они
    // попадают по тому, что под ней, например по «Популярным трекам».
    const swallow = (event: Event) => {
        if (!event.isTrusted) return

        event.preventDefault()
        event.stopPropagation()
    }
    const types = ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click', 'dblclick']

    for (const type of types) document.addEventListener(type, swallow, true)

    window.setTimeout(() => {
        for (const type of types) document.removeEventListener(type, swallow, true)
    }, 700)

    const go = () => {
        const link = findLink()

        if (link) {
            dlog('[HokenSync] Переход по ссылке ЯМ:', link.getAttribute('href'))
            link.click()
            return
        }

        if (path) navigateInApp(path)
    }

    // Переходим сразу, не дожидаясь, пока окно трека закроется своей анимацией: ссылка в нижнем плеере есть всегда, а
    // страница под окном успевает загрузиться, пока оно уезжает. Раньше ждали исчезновения окна (до 450 мс).
    go()

    // Запасной случай: окно трека всё ещё открыто — закрываем его ещё раз.
    if (hadModal) {
        window.setTimeout(() => {
            if (document.querySelector(FULLSCREEN_MODAL)) document.querySelector<HTMLElement>(FULLSCREEN_CLOSE_BUTTON)?.click()
        }, 700)
    }
}

function pathMatches(href: string, path: string): boolean {
    return href.endsWith(path) || href.includes(`${path}?`) || href.includes(`${path}#`)
}

// Ссылки ЯМ бывают и с параметрами: /album/track?albumId=10905&trackId=34568038.
function queryMatches(href: string, name: string, value: string): boolean {
    return Boolean(value) && new RegExp(`[?&]${name}=${value}(?:&|#|$)`).test(href)
}

function openArtistPage(artistId: string, name: string): void {
    const path = artistId ? `/artist/${artistId}` : ''

    openYandexPage(path, '/artist', (href) => Boolean(path) && (pathMatches(href, path) || (queryMatches(href, 'artistId', artistId) && /\/artist\?/.test(href))), name)
}

// Нажатие на название: песня в её альбоме.
function openTrackPage(trackId: string, albumId: string, title: string): void {
    const path = albumId && trackId ? `/album/${albumId}/track/${trackId}` : ''
    const trackPath = trackId ? `/track/${trackId}` : ''

    openYandexPage(path, '/track', (href) => Boolean(trackPath) && (pathMatches(href, trackPath) || queryMatches(href, 'trackId', trackId)), title)
}

let forwardingEscape = false

function isNativeMenuOpen(state: ViewState): boolean {
    return state.raised.length > 0 || findOpenMenu(state) !== null
}

// Закрыть меню «…», не трогая страницу текста и полный экран. Сначала «нажатие мимо меню» — так его
// закрывает сама Яндекс Музыка. Если не помогло, отдаём меню Escape, но не выпускаем его дальше документа,
// иначе закрылся бы и полный экран.
function closeNativeMenu(state: ViewState): void {
    const popups = Array.from(document.querySelectorAll<HTMLElement>(POPUP_SELECTOR)).filter((popup) => !state.root.contains(popup) && !menuBaseline?.has(popup))
    const shown = () => popups.find((popup) => {
        if (!popup.isConnected) return false

        const rect = popupBox(popup).getBoundingClientRect()

        return rect.width > 0 && rect.height > 0
    })
    const init = { bubbles: true, cancelable: true, composed: true, view: window, button: 0 }

    state.root.dispatchEvent(new PointerEvent('pointerdown', { ...init, pointerId: 1, pointerType: 'mouse', isPrimary: true }))
    state.root.dispatchEvent(new MouseEvent('mousedown', init))
    state.root.dispatchEvent(new PointerEvent('pointerup', { ...init, pointerId: 1, pointerType: 'mouse', isPrimary: true }))
    state.root.dispatchEvent(new MouseEvent('mouseup', init))
    state.root.dispatchEvent(new MouseEvent('click', init))

    window.setTimeout(() => {
        if (view !== state) return

        const still = shown()

        if (!still) {
            menuBaseline = null
            restoreRaised(state)
            return
        }

        const block = (event: Event) => event.stopImmediatePropagation()

        document.addEventListener('keydown', block)
        forwardingEscape = true

        try {
            still.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true, composed: true }))
        } finally {
            forwardingEscape = false
            document.removeEventListener('keydown', block)
        }

        window.setTimeout(() => {
            if (view === state && !shown()) restoreRaised(state)
        }, 120)
    }, 60)
}

function mount(track: CurrentTrack, lyrics: ViewLyrics, options: { zIndex?: number; fullscreen?: boolean }): void {
    document.getElementById(ROOT_ID)?.remove()
    clearNativeMarks()

    const fullscreen = options.fullscreen ? prepareFullscreen() : null
    const root = document.createElement('div')

    root.id = ROOT_ID

    if (options.zIndex !== undefined) root.style.zIndex = String(options.zIndex)
    if (fullscreen) root.classList.add('hs-lv-fs', 'hs-lv-fs-bg')

    root.setAttribute('role', 'dialog')
    root.setAttribute('aria-label', t('Текст песни'))

    const backdrop = div('hs-lv-backdrop')
    const left = div('hs-lv-left')
    const nowPlaying = div('hs-lv-np')
    const cover = div('hs-lv-cover')
    const meta = div('hs-lv-meta')
    const names = div('hs-lv-names')
    const titleEl = div('hs-lv-title')
    const artistEl = div('hs-lv-artist')
    // Круглые кнопки справа сверху, как в Spicy Lyrics: текст, «нравится», повтор и «свернуть».
    const toolbar = div('hs-lv-toolbar')
    const lyricsButton = createButton('hs-lv-action hs-lv-on', ICONS.lyrics, t('Текст песни'))
    const likeButton = createButton('hs-lv-action', ICONS.like, t('Нравится'))
    const repeatButton = createButton('hs-lv-action', ICONS.repeat, t('Повтор выключен'))
    const stopButton = createButton('hs-lv-stop', ICONS.stop, t('Остановить после этого трека'))
    const progress = div('hs-lv-progress')
    const seek = div('hs-lv-seek')
    const wave = document.createElement('canvas')
    const clockCurrent = div('hs-lv-clock')
    const clockTotal = div('hs-lv-clock')
    const controls = div('hs-lv-controls')
    const previous = createButton('hs-lv-ctl', ICONS.previous, t('Предыдущий трек'))
    const toggle = createButton('hs-lv-ctl hs-lv-ctl-main', `${ICONS.play}${ICONS.pause}`, t('Воспроизвести или пауза'))
    const next = createButton('hs-lv-ctl', ICONS.next, t('Следующий трек'))
    const right = div('hs-lv-right')
    const scroll = div('hs-lv-scroll')
    const list = div('hs-lv-lines')
    const close = createButton('hs-lv-close', ICONS.close, t('Закрыть'))
    const volume = div('hs-lv-volume')
    const volumeFill = div('hs-lv-volume-fill')
    const volumeIcon = createButton('hs-lv-volume-icon', ICONS.volume, t('Без звука'))

    names.append(titleEl, artistEl)

    const actions = div('hs-lv-actions')
    const clocks = div('hs-lv-clocks')

    actions.append(lyricsButton, likeButton, repeatButton)

    toolbar.append(close)
    meta.append(names, actions)
    wave.className = 'hs-lv-wave'
    seek.append(wave)
    // Кнопка остановки после трека стоит между временем: не в ряду кнопок над обложкой, где и так тесно.
    clocks.append(clockCurrent, stopButton, clockTotal)
    progress.append(seek, clocks)
    // Громкость — капсула у правого края обложки, раскрывается при наведении (как в Spicy Lyrics).
    volume.append(volumeFill, volumeIcon)
    cover.append(volume)
    controls.append(previous, toggle, next)
    nowPlaying.append(cover, meta, progress, controls)
    left.append(nowPlaying)
    scroll.append(list)
    right.append(scroll)
    // Фон — три слоя размытой обложки, медленно вращаются в разные стороны.
    backdrop.append(document.createElement('i'), document.createElement('i'))
    root.append(backdrop, left, right, toolbar)
    document.body.append(root)

    const state: ViewState = {
        root,
        backdrop,
        nowPlaying,
        details: [meta, progress, controls, volume],
        cover,
        clockCurrent,
        clockTotal,
        wave,
        waveAmp: 0,
        wavePhase: 0,
        progressValue: 0,
        titleEl,
        artistEl,
        likeButton,
        repeatButton,
        stopButton,
        // Анимации входа и выхода проявляют и гасят весь ряд кнопок сверху.
        close: toolbar,
        right,
        scroll,
        list,
        entries: [],
        elements: [],
        wordLines: [],
        wordAnimator: new WordLyricsAnimator(() => performance.now(), animationsOff),
        trackId: '',
        albumId: track.albumId ?? '',
        likeCheckedAt: 0,
        duration: 0,
        activeIndex: -2,
        frame: 0,
        lastFrameAt: performance.now(),
        scrollPos: 0,
        loadToken: 0,
        manualScrollAt: Number.NEGATIVE_INFINITY,
        lastWait: '',
        lastClock: '',
        liked: false,
        fullscreen,
        volume,
        volumeLevel: 1,
        volumeDragging: false,
        seeking: null,
        seekRelease: null,
        blur: [],
        transitioning: false,
        raised: [],
        popupFrame: 0,
        cleanups: [],
    }

    view = state
    state.cleanups.push(() => {
        restoreRaised(state)
        // Список «меню, видимых до нажатия» относится к одному открытию страницы: в следующем он устарел бы
        // и любое видимое окно ЯМ считалось бы открытым меню «…».
        menuBaseline = null
    })
    showVolume(state, getVolume() ?? 1)
    showTrack(state, track, lyrics)
    layout(state)

    // Сразу встаём на текущую строку, чтобы при открытии текст не проматывался с самого начала.
    const time = playbackTime()

    setActive(state, findActiveIndex(state.entries, time))
    updateWait(state, state.activeIndex, time)
    updateClock(state, time)
    state.scrollPos = desiredScrollTop(state)
    scroll.scrollTop = state.scrollPos
    state.scrollPos = scroll.scrollTop
    updateBlur(state)

    if (fullscreen) playFullscreenEntrance(state, fullscreen)

    const onLayout = () => layout(state)

    window.addEventListener('resize', onLayout)
    state.cleanups.push(() => window.removeEventListener('resize', onLayout))
    state.cleanups.push(startNotificationRelay(root))

    close.addEventListener('click', () => closeEverything(state))
    // Кнопка текста возвращает к обложке в полноэкранном плеере (он всегда открыт под страницей).
    lyricsButton.addEventListener('click', () => {
        if (!state.transitioning) closeLyricsView({ toCover: true })
    })
    previous.addEventListener('click', previousTrack)
    next.addEventListener('click', nextTrack)
    toggle.addEventListener('click', togglePlayPause)
    artistEl.addEventListener('click', (event) => {
        const link = event.target instanceof Element ? event.target.closest<HTMLElement>('.hs-lv-artist-link') : null

        if (link) openArtistPage(link.dataset.artistId ?? '', link.textContent ?? '')
    })
    titleEl.addEventListener('click', (event) => {
        const link = event.target instanceof Element ? event.target.closest<HTMLElement>('.hs-lv-title-link') : null

        if (link) openTrackPage(link.dataset.trackId ?? '', link.dataset.albumId ?? '', link.textContent ?? '')
    })

    // Подсказка в общем стиле аддона; текст зависит от того, включена ли остановка.
    attachTooltip(
        stopButton,
        () => (isStopArmed() ? 'Остановка включена' : 'Остановить после трека'),
        () => (isStopArmed() ? 'После этой песни воспроизведение остановится. Нажми, чтобы отменить.' : 'Песня доиграет до конца, громкость плавно уйдёт в ноль, и воспроизведение встанет на паузу.'),
    )

    stopButton.addEventListener('click', () => {
        const on = toggleStopAfterTrack()

        updateStop(state)
        showToast(on ? 'Остановка после трека' : 'Остановка отменена', on ? 'success' : 'delete', on ? t('Песня доиграет до конца с затуханием, потом воспроизведение встанет на паузу.') : t('Воспроизведение продолжится как обычно.'))
    })

    repeatButton.addEventListener('click', () => {
        const native = document.querySelector<HTMLElement>(NATIVE_REPEAT_BUTTON)

        if (native) {
            native.click()
        } else {
            const next = REPEAT_ORDER[(REPEAT_ORDER.indexOf(getRepeatMode() ?? 'none') + 1) % REPEAT_ORDER.length] ?? 'none'

            setRepeatMode(next)
        }

        // Режим повтора приходит из плеера: подхватится сам; на всякий случай проверяем чуть позже.
        window.setTimeout(() => {
            if (view === state) updateRepeat(state)
        }, 300)
    })

    likeButton.addEventListener('click', () => {
        const native = nativeLikeButton()

        if (native) {
            native.click()
            // Родная кнопка сама меняет состояние; показываем сразу и уточняем, когда она обновится.
            setLiked(state, !state.liked)
            window.setTimeout(() => view === state && syncLike(state, true), 500)

            return
        }

        // Родной кнопки нет (плеер скрыт): запасной путь через SDK, он работает только с альбомом трека.
        const liked = !state.liked

        setLiked(state, liked)
        void setTrackLiked(state.trackId, liked, state.albumId).then((accepted) => {
            if (!accepted) void refreshLike(state)
        })
    })

    // Перемотка: полоса и время идут за мышью, пока её тянут; в плеер уходит одно значение — при отпускании.
    const seekFraction = (x: number): number => {
        const rect = wave.getBoundingClientRect()

        return rect.width > 0 ? Math.min(Math.max((x - rect.left) / rect.width, 0), 1) : 0
    }

    seek.addEventListener('pointerdown', (event) => {
        if (event.button !== 0 || state.duration <= 0) return

        event.preventDefault()
        seek.setPointerCapture(event.pointerId)
        state.seeking = seekFraction(event.clientX)
        root.classList.add('hs-lv-seeking')
        updateClock(state, state.seeking * state.duration)
    })

    seek.addEventListener('pointermove', (event) => {
        if (state.seeking === null) return

        state.seeking = seekFraction(event.clientX)
        updateClock(state, state.seeking * state.duration)
    })

    const endSeek = (commit: boolean) => {
        if (state.seeking === null) return

        const time = state.seeking * state.duration

        state.seeking = null
        root.classList.remove('hs-lv-seeking')

        if (!commit) return

        state.seekRelease = { time, at: performance.now() }
        state.manualScrollAt = Number.NEGATIVE_INFINITY
        setProgress(time)
    }

    seek.addEventListener('pointerup', () => endSeek(true))
    seek.addEventListener('pointercancel', () => endSeek(false))

    // Громкость: тянем по капсуле вверх-вниз, колесо — шаг 5%, значок — без звука и обратно.
    let beforeMute = state.volumeLevel > 0 ? state.volumeLevel : 0.5
    const applyVolume = (level: number) => {
        showVolume(state, level)
        setVolume(state.volumeLevel)
    }
    const volumeAt = (y: number): number => {
        const rect = volume.getBoundingClientRect()

        return rect.height > 0 ? 1 - (y - rect.top) / rect.height : state.volumeLevel
    }

    volume.addEventListener('pointerdown', (event) => {
        if (event.button !== 0 || (event.target instanceof Element && event.target.closest('.hs-lv-volume-icon'))) return

        event.preventDefault()
        event.stopPropagation()
        volume.setPointerCapture(event.pointerId)
        state.volumeDragging = true
        volume.classList.add('hs-lv-dragging')
        applyVolume(volumeAt(event.clientY))
    })

    volume.addEventListener('pointermove', (event) => {
        if (state.volumeDragging) applyVolume(volumeAt(event.clientY))
    })

    const endVolume = () => {
        if (!state.volumeDragging) return

        state.volumeDragging = false
        volume.classList.remove('hs-lv-dragging')

        if (state.volumeLevel > 0) beforeMute = state.volumeLevel
    }

    volume.addEventListener('pointerup', endVolume)
    volume.addEventListener('pointercancel', endVolume)

    volume.addEventListener(
        'wheel',
        (event) => {
            event.preventDefault()
            event.stopPropagation()
            applyVolume(state.volumeLevel - Math.sign(event.deltaY) * 0.05)

            if (state.volumeLevel > 0) beforeMute = state.volumeLevel
        },
        { passive: false },
    )

    volumeIcon.addEventListener('click', (event) => {
        event.stopPropagation()

        if (state.volumeLevel > 0) {
            beforeMute = state.volumeLevel
            applyVolume(0)
        } else {
            applyVolume(beforeMute)
        }
    })

    const markManual = () => {
        state.manualScrollAt = performance.now()
    }

    // Колёсико крутим сами: полноэкранный плеер Яндекс Музыки под страницей перехватывает его и гасит
    // обычную прокрутку. Ловим раньше него (на window в фазе перехвата) и двигаем текст сами.
    // Прокрутка плавная: колёсико задаёт цель, а текст доезжает до неё с затуханием.
    let wheelTarget: number | null = null
    let wheelPos = 0
    let wheelFrame = 0
    let wheelLast = 0

    const wheelStep = (now: number) => {
        wheelFrame = 0

        if (view !== state || wheelTarget === null) return

        const dt = Math.min(0.05, Math.max(0.001, (now - wheelLast) / 1000))

        wheelLast = now
        wheelPos += (wheelTarget - wheelPos) * (1 - Math.exp(-dt * 12))

        if (Math.abs(wheelTarget - wheelPos) < 0.5) {
            wheelPos = wheelTarget
            wheelTarget = null
        }

        markManual()
        state.scroll.scrollTop = wheelPos
        state.scrollPos = wheelPos

        if (wheelTarget !== null) wheelFrame = requestAnimationFrame(wheelStep)
    }

    const onWheel = (event: WheelEvent) => {
        if (!(event.target instanceof Node) || !state.right.contains(event.target)) return

        event.preventDefault()
        event.stopPropagation()

        const unit = event.deltaMode === 1 ? 40 : event.deltaMode === 2 ? state.scroll.clientHeight : 1
        const max = Math.max(0, state.scroll.scrollHeight - state.scroll.clientHeight)

        if (wheelTarget === null) wheelPos = state.scroll.scrollTop

        wheelTarget = Math.max(0, Math.min(max, (wheelTarget ?? wheelPos) + event.deltaY * unit))
        markManual()

        if (animationsOff()) {
            wheelPos = wheelTarget
            wheelTarget = null
            state.scroll.scrollTop = wheelPos
            state.scrollPos = wheelPos
            return
        }

        if (!wheelFrame) {
            wheelLast = performance.now()
            wheelFrame = requestAnimationFrame(wheelStep)
        }
    }

    window.addEventListener('wheel', onWheel, { capture: true, passive: false })
    state.cleanups.push(() => {
        window.removeEventListener('wheel', onWheel, true)
        if (wheelFrame) cancelAnimationFrame(wheelFrame)
    })
    scroll.addEventListener('touchmove', markManual, { passive: true })

    const onKeyDown = (event: KeyboardEvent) => {
        if (event.key !== 'Escape' || state.transitioning || forwardingEscape) return

        // Открыто меню «…»: Escape закрывает только его.
        if (isNativeMenuOpen(state)) {
            event.preventDefault()
            event.stopImmediatePropagation()
            closeNativeMenu(state)
            return
        }

        // В полноэкранном плеере Escape сворачивает только текст, а само окно трека остаётся.
        if (state.fullscreen) {
            event.preventDefault()
            event.stopImmediatePropagation()
        }

        closeLyricsView({ toCover: true })
    }

    window.addEventListener('keydown', onKeyDown, true)
    state.cleanups.push(() => window.removeEventListener('keydown', onKeyDown, true))

    // Переход по ссылке или пункту меню Яндекс Музыки закрывает страницу текста.
    const onClick = (event: MouseEvent) => {
        const target = event.target instanceof Element ? event.target : null

        if (state.transitioning) return
        if (target && !target.closest(`#${ROOT_ID}`) && target.closest(NAVIGATION_SELECTOR)) closeLyricsView()
    }

    document.addEventListener('click', onClick, true)
    state.cleanups.push(() => document.removeEventListener('click', onClick, true))

    // Первая страница, о которой сообщил PulseSync, — текущая; закрываемся, когда адрес меняется.
    let route: string | null = null
    const stopRoute = onHostRouteChange((path) => {
        if (route !== null && path !== route && !state.transitioning) closeLyricsView()

        route = path
    })

    if (stopRoute) state.cleanups.push(stopRoute)

    perf.events = 0
    dlog(`[HokenSync] Страница текста открыта: «${state.trackId}», остановка после трека: ${isStopArmed() ? 'включена' : 'выключена'}. Замер кадров [HokenSync PERF] придёт через 5 с.`)

    state.frame = requestAnimationFrame(() => tick(state))
}

// Кнопка текста в полноэкранном плеере: текст закрывается, обложка плавно едет в центр на место родной,
// подписи и текст гаснут, а родное содержимое окна проявляется под нами. Обратное движение к playFullscreenEntrance.
// false — обложки для переезда нет (тогда страница закрывается обычным сдвигом вниз).
function collapseToCover(state: ViewState, fullscreen: FullscreenContext, remove: () => void): boolean {
    const target = fullscreen.cover?.getBoundingClientRect()
    const current = state.cover.getBoundingClientRect()

    if (!target || target.width <= 0 || current.width <= 0 || !canAnimate(state.cover)) return false

    const end: Keyframe = { transform: coverTransform(target, current) }
    const radius = nativeRadius(fullscreen, target, current)

    if (radius) end.borderRadius = radius

    const hold = { duration: 260, easing: OUT_EASING, fill: 'forwards' } as const

    // Фон из обложки растворяется, пока обложка едет на место: родной фон окна трека чёрный, и в конце не должно быть скачка.
    state.root.classList.add('hs-lv-fs-bg')

    for (const element of state.details) element.animate([{ opacity: 1 }, { opacity: 0, transform: 'translateY(10px)' }], hold)

    state.right.animate([{ opacity: 1 }, { opacity: 0, transform: 'translateX(-6%)' }], { ...hold, duration: FS_MOVE_MS * 0.6 })
    state.close.animate([{ opacity: 1 }, { opacity: 0 }], hold)

    const settle = () => {
        // Пока мы переезжали, страницу открыли заново: родное окно теперь принадлежит новой странице, его не трогаем.
        if (view?.fullscreen) {
            state.root.remove()
            return
        }

        // Наша обложка стоит на месте родной: родная и содержимое окна проявляются, наш фон растворяется.
        fullscreen.cover?.removeAttribute(FS_COVER_ATTRIBUTE)
        revealNative(fullscreen)

        state.root.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 280, easing: 'ease-out', fill: 'forwards' }).finished.then(remove, remove)
    }

    state.cover.animate([{ transform: 'none' }, end], { duration: FS_MOVE_MS, easing: FS_EASING, fill: 'forwards' }).finished.then(settle, settle)

    window.setTimeout(remove, FS_MOVE_MS + 900)

    return true
}

// toCover — вернуться к обложке в полноэкранном плеере (кнопка текста, Escape); иначе страница целиком уезжает вниз.
export function closeLyricsView(options: { toCover?: boolean } = {}): void {
    const state = view

    pendingReopen = null

    if (!state) return

    view = null
    state.loadToken++
    cancelAnimationFrame(state.frame)

    for (const cleanup of state.cleanups) cleanup()

    state.root.classList.add('hs-lv-closing')

    let removed = false
    const remove = () => {
        if (removed) return

        removed = true

        if (state.fullscreen) {
            state.fullscreen.cover?.removeAttribute(FS_COVER_ATTRIBUTE)
            revealNative(state.fullscreen)
        }

        state.root.remove()
    }

    // Окно трека уже закрыли или анимации выключены: убираем сразу.
    const fullscreen = state.fullscreen

    if (animationsOff() || (fullscreen && !fullscreen.modal.isConnected)) {
        remove()
        return
    }

    if (options.toCover && fullscreen && collapseToCover(state, fullscreen, remove)) return

    // Вся страница целиком уезжает вниз. Запасной таймер — если анимация не запустилась.
    if (typeof state.root.animate === 'function') {
        state.root
            .animate([{ transform: 'translateY(0)' }, { transform: 'translateY(100%)' }], {
                duration: CLOSE_MS,
                easing: 'cubic-bezier(.4, 0, .9, .5)',
                fill: 'forwards',
            })
            .finished.then(remove, remove)
    }

    window.setTimeout(remove, CLOSE_MS + 150)
}
