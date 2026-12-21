import { dlog, dwarn, setDebugFromSettings } from './log'
import type { AddonSettings } from '@pulsesync/yamusic-types'
import { canReadSettings, getAddonSettings, readBooleanSetting, readStringSetting } from './pulsesync'

// Имя, под которым PulseSync отдаёт настройки аддона.
const ADDON_NAME = 'hokensync'

export type Language = 'ru' | 'en' | 'zh'

export interface HokenSettings {
    language: Language
    seekStepSync: number
    // Миллисекунды: на столько раньше нажатия ставится метка слова при разметке на лету.
    wordTapDelay: number
    seekStepBreak: number
    hotkeyOpen: string
    hotkeyLabelMenu: string
    hotkeyStream: string
    // «Оформление HokenSync» — единственный переключатель: тема, стекло, фон из обложки, параллакс и пульсация.
    // glass, glassYandexWindows, coverBackground, beatShake и floatingTheme всегда равны design.
    design: boolean
    // true — меню и подсказки в стиле «жидкое стекло», false — обычный фон.
    glass: boolean
    animationsOff: boolean
    // Стекло для окон самой Яндекс Музыки, фон из обложки и своя страница текста (переключатели в настройках).
    glassYandexWindows: boolean
    coverBackground: boolean
    lyricsPage: boolean
    // «Журнал в консоль»: подробный вывод аддона в консоль (см. log.ts).
    // Надпись с версией аддона в левом верхнем углу (ui/version-badge.ts).
    showVersion: boolean
    debugLog: boolean
    // «Остановить после трека» не учитывает плавный переход Яндекса: песня доигрывает до конца (нужно, если переход выключен).
    stopFullSong: boolean
    // Когда ставить паузу: за несколько секунд до конца с затуханием ('before') или в момент перехода Яндекса к следующей песне ('next').
    stopMode: 'before' | 'next'
    beatShake: boolean
    floatingTheme: boolean
    // Пульсация (beat-shake.ts): отдельных настроек нет, значения фиксированные (см. DEFAULTS).
    pulseAlgorithm: PulseAlgorithm
    pulseStrength: number
    pulseSensitivity: number
    pulseCover: boolean
    pulseLyrics: boolean
    pulseBackground: boolean
    pulseGlow: boolean
}

export type PulseAlgorithm = 'bass' | 'energy' | 'flux' | 'mix'

const LANGUAGES: Language[] = ['ru', 'en', 'zh']

const DEFAULTS: HokenSettings = {
    language: 'ru',
    seekStepSync: 3,
    wordTapDelay: 150,
    seekStepBreak: 5,
    hotkeyOpen: 'Ctrl+Alt+L',
    hotkeyLabelMenu: 'Alt+S',
    hotkeyStream: 'Ctrl+Alt+A',
    // До чтения настроек — как по умолчанию: оформление выключено, Яндекс Музыка не перекрашивается.
    design: false,
    glass: false,
    animationsOff: false,
    glassYandexWindows: false,
    coverBackground: false,
    lyricsPage: true,
    showVersion: true,
    debugLog: false,
    stopFullSong: false,
    stopMode: 'before',
    beatShake: false,
    floatingTheme: false,
    pulseAlgorithm: 'bass',
    pulseStrength: 5,
    pulseSensitivity: 5,
    pulseCover: true,
    pulseLyrics: true,
    pulseBackground: true,
    pulseGlow: true,
}

let current: HokenSettings = DEFAULTS
let subscribed = false
let stopWatching: (() => void) | null = null

function readStep(settings: AddonSettings, key: string, fallback: number, max: number): number {
    const value = Number(readStringSetting(settings, key, String(fallback)))

    return Number.isFinite(value) ? Math.min(max, Math.max(1, Math.round(value))) : fallback
}

function readDelay(settings: AddonSettings, key: string, fallback: number, max: number): number {
    const value = Number(readStringSetting(settings, key, String(fallback)))

    return Number.isFinite(value) ? Math.min(max, Math.max(0, Math.round(value))) : fallback
}

interface Hotkey {
    ctrl: boolean
    alt: boolean
    shift: boolean
    key: string
}

// «Ctrl+Alt+L» → разобранная клавиша. null — запись непонятная или без Ctrl/Alt.
function parseHotkey(combo: string): Hotkey | null {
    const parts = combo
        .split('+')
        .map((part) => part.trim().toLowerCase())
        .filter(Boolean)

    const keys = parts.filter((part) => part !== 'ctrl' && part !== 'alt' && part !== 'shift')

    const hotkey: Hotkey = {
        ctrl: parts.includes('ctrl'),
        alt: parts.includes('alt'),
        shift: parts.includes('shift'),
        key: (keys[0] ?? '').toUpperCase(),
    }

    if (keys.length !== 1 || !/^[A-Z0-9]$/.test(hotkey.key)) return null
    if (!hotkey.ctrl && !hotkey.alt) return null

    return hotkey
}

// Совпадает ли нажатие с клавишей из настроек. Сравнение по event.code: работает на любой раскладке.
export function matchesHotkey(event: KeyboardEvent, combo: string): boolean {
    const hotkey = parseHotkey(combo)

    if (!hotkey) return false

    const code = /[A-Z]/.test(hotkey.key) ? `Key${hotkey.key}` : `Digit${hotkey.key}`

    // На польской, немецкой и других раскладках AltGr приходит как Ctrl+Alt: AltGr+L — это «ł».
    // Такое нажатие — набор буквы, а не горячая клавиша, иначе её нельзя было бы напечатать.
    if (hotkey.ctrl && hotkey.alt && event.getModifierState?.('AltGraph')) return false

    return (
        event.code === code &&
        event.ctrlKey === hotkey.ctrl &&
        event.altKey === hotkey.alt &&
        event.shiftKey === hotkey.shift &&
        !event.metaKey
    )
}

// Для подсказок: «Ctrl+Alt+L» → ['Ctrl', 'Alt', 'L'].
export function hotkeyKeys(combo: string): string[] {
    const hotkey = parseHotkey(combo)

    if (!hotkey) return []

    return [hotkey.ctrl ? 'Ctrl' : '', hotkey.alt ? 'Alt' : '', hotkey.shift ? 'Shift' : '', hotkey.key].filter(Boolean)
}

function parse(settings: AddonSettings): HokenSettings {
    const language = Number(readStringSetting(settings, 'language', '1'))
    // Всё оформление включается и выключается одним переключателем.
    const design = readBooleanSetting(settings, 'design', false)

    return {
        language: LANGUAGES[language - 1] ?? DEFAULTS.language,
        seekStepSync: readStep(settings, 'seekStepSync', DEFAULTS.seekStepSync, 10),
        wordTapDelay: readDelay(settings, 'wordTapDelay', DEFAULTS.wordTapDelay, 500),
        seekStepBreak: readStep(settings, 'seekStepBreak', DEFAULTS.seekStepBreak, 15),
        // Горячие клавиши не настраиваются.
        hotkeyOpen: DEFAULTS.hotkeyOpen,
        hotkeyLabelMenu: DEFAULTS.hotkeyLabelMenu,
        hotkeyStream: DEFAULTS.hotkeyStream,
        design,
        glass: design,
        animationsOff: readBooleanSetting(settings, 'disableAnimations', false),
        glassYandexWindows: design,
        coverBackground: design,
        lyricsPage: readBooleanSetting(settings, 'lyricsPage', true),
        showVersion: readBooleanSetting(settings, 'showVersion', true),
        debugLog: readBooleanSetting(settings, 'debugLog', false),
        stopFullSong: readBooleanSetting(settings, 'stopFullSong', false),
        stopMode: Number(readStringSetting(settings, 'stopMode', '1')) === 2 ? 'next' : 'before',
        beatShake: design,
        floatingTheme: design,
        pulseAlgorithm: DEFAULTS.pulseAlgorithm,
        pulseStrength: DEFAULTS.pulseStrength,
        pulseSensitivity: DEFAULTS.pulseSensitivity,
        pulseCover: DEFAULTS.pulseCover,
        pulseLyrics: DEFAULTS.pulseLyrics,
        pulseBackground: DEFAULTS.pulseBackground,
        pulseGlow: DEFAULTS.pulseGlow,
    }
}

// Атрибуты на <html>: тосты и баннер лежат в body вне нашего окна, поэтому CSS опирается на корень страницы.
function applyAttributes(): void {
    const root = document.documentElement

    root.setAttribute('data-hokensync-design', current.design ? 'on' : 'off')
    root.setAttribute('data-hokensync-style', current.glass ? 'glass' : 'normal')
    root.setAttribute('data-hokensync-anim', current.animationsOff ? 'off' : 'on')
    root.setAttribute('data-hokensync-ymglass', current.glassYandexWindows ? 'on' : 'off')
    root.setAttribute('data-hokensync-cover', current.coverBackground ? 'on' : 'off')
    root.setAttribute('data-hokensync-lyricspage', current.lyricsPage ? 'on' : 'off')
    root.setAttribute('data-hokensync-versionbadge', current.showVersion ? 'on' : 'off')
    root.setAttribute('data-hokensync-beat', current.beatShake ? 'on' : 'off')
    root.setAttribute('data-hokensync-theme', current.floatingTheme ? 'on' : 'off')

    applyIconAnimation()
}

// Градиент значка HokenSync в плеере анимируется внутри самого SVG, CSS его не останавливает.
// Вызывается и при смене настройки, и сразу после появления кнопки в плеере.
export function applyIconAnimation(): void {
    document
        .querySelectorAll<SVGSVGElement>('[data-hokensync-open] svg, [data-hokensync-fullscreen] svg')
        .forEach((svg) => {
            if (current.animationsOff) svg.pauseAnimations()
            else svg.unpauseAnimations()
        })
}

function reload(): void {
    // PulseSync API мог ещё не появиться: тогда остаются прежние значения, повторим при следующем обращении.
    if (!canReadSettings()) return

    try {
        current = parse(getAddonSettings(ADDON_NAME).getCurrent())
        setDebugFromSettings(current.debugLog)

        if (!subscribed) {
            subscribed = true

            const unsubscribe: unknown = getAddonSettings(ADDON_NAME).onChange(() => reload())

            stopWatching = typeof unsubscribe === 'function' ? (unsubscribe as () => void) : null
        }

        dlog('[HokenSync] Настройки:', current)
    } catch (error) {
        dwarn('[HokenSync] Не удалось прочитать настройки:', error)
    }

    applyAttributes()
}

// Атрибуты на <html>, которые ставит аддон. При выключении аддона их снимаем: оформление и стили сразу перестают действовать.
const ATTRIBUTE_NAMES = ['design', 'style', 'anim', 'ymglass', 'cover', 'lyricspage', 'versionbadge', 'beat', 'theme'].map((name) => `data-hokensync-${name}`)

export function initSettings(): () => void {
    applyAttributes()
    reload()

    // Возвращает функцию отключения: подписка на настройки снимается (при повторном запуске она оформится заново).
    return () => {
        stopWatching?.()
        stopWatching = null
        subscribed = false
        current = DEFAULTS
        setDebugFromSettings(false)

        for (const name of ATTRIBUTE_NAMES) document.documentElement.removeAttribute(name)
    }
}

export function getHokenSettings(): HokenSettings {
    if (!subscribed) reload()

    return current
}