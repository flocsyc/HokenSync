import { getHokenSettings, hotkeyKeys } from '../hoken-settings'
import { t } from '../i18n'
import { isStopArmed } from '../stop-after-track'

interface Tip {
    title: string
    text: string
    // Горячие клавиши показываются отдельными «клавишами» справа от заголовка.
    keys?: string[]
}

const tip = (title: string, text: string, keys?: string[]): Tip => ({ title, text, keys })

const SHOW_DELAY_MS = 350
const GAP_PX = 10
const EDGE_PX = 8

const STOP = tip('Стоп', 'Остановить фрагмент.')
const REPEAT_BREAK = tip('Повторить', 'Проиграть участок заново. Space.')
const CLEAR_CACHE = tip('Очистить сохранённые', 'Удалить тексты, найденные автоматически. Твои останутся.')
const STOP_AFTER_OFF = tip('Остановить после трека', 'Песня доиграет до конца, громкость плавно уйдёт в ноль, и воспроизведение встанет на паузу.')
const STOP_AFTER_ON = tip('Остановка включена', 'После этой песни воспроизведение остановится. Нажми, чтобы отменить.')
const MISFIT = tip('Текст не подходит', 'Найденный текст перестанет показываться для этой песни, как будто ничего не нашлось. Свой текст и текст Яндекса не затрагиваются.')
const MISFIT_RESTORE = tip('Вернуть найденный текст', 'Найденный текст снова будет показываться для этой песни.')
const LYRICS_TOGGLE = tip('Текст песни', 'Выключи, и HokenSync не будет искать и показывать текст этой песни, как будто его нет.')
const PUBLISH_TIP = tip('Опубликовать в LRCLIB', 'Отправить свой текст на lrclib.net, чтобы он был у всех. Удалить его потом нельзя.')
const PUBLISHED_TIP = tip('Уже опубликован в LRCLIB', 'Этот текст уже есть на lrclib.net. Можно отправить его ещё раз, например после правок.')
const UNLIST = tip('Убрать из списка', 'Текст исчезнет из этого списка, но останется найденным и продолжит показываться у песни. Это не правка.')
const DOWNLOAD = tip('Скачать LRC', 'Скачать текст песни в читаемый файл на ваш ПК.')
const DELETE_BREAK = tip('Удалить проигрыш', 'Подсветка снова продлится до следующей строки.')
const END_TIP = tip('Конец строки', 'Момент, когда подсветка гаснет.')
const COPY_TIP = tip('Копировать текст', 'Скопировать весь текст песни.')
const EDIT_LINE_TIP = tip('Изменить текст', 'Переписать строку. Enter — применить, Esc — отмена.')
const ADD_LINE_TIP = tip('Добавить', 'Строку ниже или метку части над этой строкой.')
const CHANGE_LABEL_TIP = tip('Изменить метку', 'Заменить на другую.')
const INSERT_LINE_TIP = tip('Вставить строку', 'Новая строка после этой. Enter — добавить, Esc — отмена.')
const DELETE_LINE_TIP = tip('Удалить строку', 'Убрать строку из текста.')
const BACKUP_SAVE_TIP = tip(
    'Сохранить копию в файл',
    'Все твои тексты одним файлом .json. Пригодится при переносе на другой ПК или после переустановки.',
)
const BACKUP_LOAD_TIP = tip(
    'Загрузить копию из файла',
    'Выбери файл .json, сохранённый ранее. Новые тексты добавятся, а если песня уже есть, останется более свежая версия.',
)
const DELETE_LABEL_TIP = tip('Удалить метку', 'Метка исчезнет, строки останутся.')

// Только кнопки, которым нужно пояснение. «Закрыть», «Назад», «Отмена», крестик и т.п. подсказок не получают.
// На экране проверки подсказок нет вообще. Ключ — подпись кнопки без ведущего значка (⏮ ▶ ♫ ↩).
const TIPS = new Map<string, Tip>([
    ['Только слово', tip('Только слово', 'Песня играет только выбранное слово: от его начала до конца. Пока включён повтор (L), слово повторяется.', ['W'])],
    ['Вернуть', tip('Вернуть', 'Вернуть правку, которую только что отменили.')],
    ['Отменить', tip('Отменить', 'Вернуть строку на шаг назад: последний таймкод, сдвиг или перетаскивание.')],
    ['Изменить таймкоды отдельных строк', tip('Изменить таймкоды', 'Поправить время строк без новой разметки.')],
    ['Начать синхронизацию', tip('Начать разметку', 'Песня заиграет с начала. Enter — начало строки.')],
    ['Удалить черновик', tip('Удалить черновик', 'Стереть незавершённую разметку.')],
    ['Найти текст', tip('Найти текст', 'Поискать текст этой песни в LRCLIB.')],
    ['Форматирование', tip('Форматирование', 'Убрать лишние пробелы и знаки в конце строк. Метки остаются.')],
    ['Из файла', tip('Загрузить из файла', 'Файл .lrc с таймкодами или .txt с текстом. Можно просто перетащить его в поле.')],
    ['Метка', tip('Метка части', 'Вставить в место курсора. Выбор — цифрой.', ['Alt', 'S'])],

    ['Проигрыш', tip('Проигрыш', 'Поставить здесь.', ['B'])],

    ['Поставить проигрыш', tip('Поставить проигрыш', 'Метка на текущем моменте.', ['Enter'])],

    ['Изменить', tip('Изменить строку', 'Поправить время начала на слух.')],
    ['Проигрыш после', tip('Проигрыш после', 'Отметить, где он начинается.')],
    ['Изменить проигрыш', tip('Изменить проигрыш', 'Передвинуть начало проигрыша.')],
    ['Задать конец', END_TIP],
    ['Изменить конец', END_TIP],
])

const PATTERNS: Array<[RegExp, Tip]> = [
]

let tooltip: HTMLDivElement | null = null
let titleElement: HTMLDivElement | null = null
let textElement: HTMLDivElement | null = null
let keysElement: HTMLDivElement | null = null
let current: HTMLButtonElement | null = null
let showTimer: number | null = null
let visible = false
let observer: MutationObserver | null = null

function normalizeLabel(raw: string): string {
    return raw.replace(/^[⏮⏸▶⏹♫↩]\uFE0F?\s*/u, '').trim()
}

function takeNativeTitle(button: HTMLButtonElement): void {
    const native = button.getAttribute('title')

    if (!native) return

    button.dataset.hsLabel = native

    if (!button.hasAttribute('aria-label')) {
        button.setAttribute('aria-label', native)
    }

    // Иначе поверх нашей подсказки появится стандартная.
    button.removeAttribute('title')
}

function secondsWord(value: number): string {
    const { language } = getHokenSettings()

    if (language === 'en') return value === 1 ? 'second' : 'seconds'
    if (language === 'zh') return '秒'

    const last = value % 10
    const tens = value % 100

    if (last === 1 && tens !== 11) return 'секунду'
    if (last >= 2 && last <= 4 && (tens < 12 || tens > 14)) return 'секунды'

    return 'секунд'
}

// Кнопки перемотки: шаг берётся из подписи кнопки. Текст зависит от экрана: на проигрыше зажатие не ускоряет.
function seekTip(forward: boolean, seconds: number): Tip {
    const onBreakScreen = Boolean(document.getElementById('hokensync-break-current-time'))

    return tip(
        t(forward ? 'Вперёд на {n} {unit}' : 'Назад на {n} {unit}', { n: seconds, unit: secondsWord(seconds) }),
        onBreakScreen ? 'Перемотка песни.' : 'Зажми — перемотка ускоряется.',
        [forward ? '→' : '←'],
    )
}

// Подпись кнопки уже переведена, а таблица подсказок ищется по русской: находим русский ключ по текущему языку.
function russianKey(label: string): string {
    for (const key of TIPS.keys()) {
        if (t(key) === label) return key
    }

    return label
}

function resolveTip(button: HTMLButtonElement): Tip | null {
    // У неактивной кнопки подсказки нет.
    if (button.disabled) return null

    // Значки редактора (под строкой со словом): заголовок, пояснение и клавиши лежат в самой кнопке.
    if (button.classList.contains('hs-ed-iconbtn') || button.classList.contains('hs-ed-tipbtn')) {
        return button.dataset.hsTip ? tip(button.dataset.hsTipTitle ?? '', button.dataset.hsTip, button.dataset.hsTipKeys?.split('|')) : null
    }

    if (button.id === 'hokensync-cache-clear-btn') return CLEAR_CACHE
    if (button.id === 'hokensync-lyrics-toggle') return LYRICS_TOGGLE
    if (button.id === 'hokensync-stream-btn') return tip('Поток исполнителей', 'Слушать песни только выбранных исполнителей: по очереди или вперемешку', hotkeyKeys(getHokenSettings().hotkeyStream))
    if (button.id === 'hokensync-misfit-btn') return button.classList.contains('is-restore') ? MISFIT_RESTORE : MISFIT
    if (button.id === 'hokensync-stop-after-btn') return isStopArmed() ? STOP_AFTER_ON : STOP_AFTER_OFF
    if (button.id === 'hokensync-memory-status') return button.dataset.hsTip ? tip('Текст песни', button.dataset.hsTip) : null
    if (button.classList.contains('hokensync-library-save')) return BACKUP_SAVE_TIP
    if (button.classList.contains('hokensync-library-load')) return BACKUP_LOAD_TIP
    if (button.classList.contains('hokensync-saved-lyrics-publish')) return button.classList.contains('hokensync-published') ? PUBLISHED_TIP : PUBLISH_TIP
    if (button.classList.contains('hokensync-saved-lyrics-unlist')) return UNLIST
    if (button.classList.contains('hokensync-saved-lyrics-download')) return DOWNLOAD
    // Плашка формата (TEXT / LRC / WORD) и кнопка «Скачать» на экране версий: текст подсказки лежит в самой кнопке.
    if (button.classList.contains('hokensync-format-badge') || button.classList.contains('hokensync-version-download')) {
        return button.dataset.hsTip ? tip(button.dataset.hsTipTitle ?? '', button.dataset.hsTip) : null
    }
    if (button.classList.contains('hokensync-resync-delete')) return DELETE_BREAK
    if (button.classList.contains('hokensync-copy-btn')) return COPY_TIP
    if (button.classList.contains('hokensync-tool-edit')) return EDIT_LINE_TIP
    if (button.classList.contains('hokensync-tool-add')) return ADD_LINE_TIP
    if (button.classList.contains('hokensync-tool-insert')) return INSERT_LINE_TIP
    if (button.classList.contains('hokensync-tool-label')) return CHANGE_LABEL_TIP
    if (button.classList.contains('hokensync-tool-section')) return DELETE_LABEL_TIP
    if (button.classList.contains('hokensync-tool-delete')) return DELETE_LINE_TIP

    const label = normalizeLabel(button.dataset.hsLabel ?? button.textContent ?? '')

    if (button.closest('.hokensync-delete-modal')) return null

    // На экране проверки (и при правке строки) подсказки не показываются.
    if (document.getElementById('hokensync-review-line')) return null

    if (button.id === 'hokensync-repeat-btn') {
        return label === t('Стоп') ? STOP : REPEAT_BREAK
    }

    if (label === t('Метка')) {
        return tip('Метка части', 'Вставить в место курсора. Выбор — цифрой.', hotkeyKeys(getHokenSettings().hotkeyLabelMenu))
    }

    const seek = label.match(/^([−–-]|\+)(\d+) (?:с|s|秒)$/)

    if (seek) return seekTip(seek[1] === '+', Number(seek[2]))

    const exact = TIPS.get(label) ?? TIPS.get(russianKey(label))

    if (exact) return exact

    for (const [pattern, value] of PATTERNS) {
        if (pattern.test(label)) return value
    }

    return null
}

function ensureTooltip(overlay: HTMLElement): HTMLDivElement {
    if (tooltip && tooltip.isConnected && tooltip.parentElement === overlay) {
        return tooltip
    }

    tooltip = document.createElement('div')
    tooltip.id = 'hokensync-tooltip'
    tooltip.setAttribute('role', 'tooltip')

    const head = document.createElement('div')
    head.className = 'hokensync-tooltip-head'

    titleElement = document.createElement('div')
    titleElement.className = 'hokensync-tooltip-title'

    keysElement = document.createElement('div')
    keysElement.className = 'hokensync-tooltip-keys'

    head.appendChild(titleElement)
    head.appendChild(keysElement)

    textElement = document.createElement('div')
    textElement.className = 'hokensync-tooltip-text'

    tooltip.appendChild(head)
    tooltip.appendChild(textElement)
    overlay.appendChild(tooltip)

    return tooltip
}

function place(element: HTMLDivElement, button: HTMLButtonElement): void {
    const rect = button.getBoundingClientRect()
    const width = element.offsetWidth
    const height = element.offsetHeight

    let placement: 'top' | 'bottom' = 'top'
    let top = rect.top - height - GAP_PX

    if (top < EDGE_PX) {
        placement = 'bottom'
        top = rect.bottom + GAP_PX
    }

    top = Math.min(top, window.innerHeight - height - EDGE_PX)

    const left = Math.min(
        Math.max(EDGE_PX, rect.left + rect.width / 2 - width / 2),
        window.innerWidth - width - EDGE_PX,
    )

    element.dataset.placement = placement
    element.style.left = `${Math.round(left)}px`
    element.style.top = `${Math.round(Math.max(EDGE_PX, top))}px`
}

function showNow(overlay: HTMLElement, button: HTMLButtonElement, content: Tip): void {
    if (current !== button || !button.isConnected) return

    const element = ensureTooltip(overlay)

    if (titleElement) titleElement.textContent = t(content.title)
    if (textElement) textElement.textContent = t(content.text)

    if (keysElement) {
        keysElement.replaceChildren(
            ...(content.keys ?? []).map((key) => {
                const cap = document.createElement('kbd')
                cap.textContent = key
                return cap
            }),
        )
    }

    place(element, button)

    visible = true
    element.classList.add('hokensync-tooltip-visible')
}

function cancelPending(): void {
    if (showTimer !== null) {
        window.clearTimeout(showTimer)
        showTimer = null
    }
}

// Если кнопку убрали при перерисовке (например, нажали Enter), подсказка не должна остаться.
function watchRemoval(overlay: HTMLElement): void {
    observer?.disconnect()

    observer = new MutationObserver(() => {
        if (current && !current.isConnected) hideTooltip()
    })

    observer.observe(overlay, { childList: true, subtree: true })
}

export function hideTooltip(): void {
    cancelPending()

    observer?.disconnect()
    observer = null

    current = null
    visible = false

    tooltip?.classList.remove('hokensync-tooltip-visible')
}

// Та же подсказка для отдельной кнопки вне нашего окна (кнопка HokenSync в панели плеера).
// title и text можно передать функциями: подсказка тогда меняется вместе с состоянием кнопки.
export function attachTooltip(button: HTMLButtonElement, title: string | (() => string), text: string | (() => string), keys?: string[]): void {
    const getContent = (): Tip => tip(typeof title === 'function' ? title() : title, typeof text === 'function' ? text() : text, keys)

    button.addEventListener('pointerenter', () => {
        const wasVisible = visible

        cancelPending()
        current = button
        watchRemoval(document.body)

        if (wasVisible) {
            showNow(document.body, button, getContent())
            return
        }

        showTimer = window.setTimeout(() => {
            showTimer = null
            showNow(document.body, button, getContent())
        }, SHOW_DELAY_MS)
    })

    button.addEventListener('pointerleave', () => hideTooltip())
    button.addEventListener('pointerdown', () => hideTooltip())
}

export function installTooltips(overlay: HTMLElement): void {
    hideTooltip()

    overlay.addEventListener('pointerover', (event) => {
        const target = event.target

        if (!(target instanceof Element)) return

        const button = target.closest('button')

        if (!(button instanceof HTMLButtonElement) || !overlay.contains(button)) {
            hideTooltip()
            return
        }

        if (button === current) return

        takeNativeTitle(button)

        const content = resolveTip(button)

        if (!content) {
            hideTooltip()
            return
        }

        const wasVisible = visible

        cancelPending()
        current = button
        watchRemoval(overlay)

        if (wasVisible) {
            showNow(overlay, button, content)
            return
        }

        showTimer = window.setTimeout(() => {
            showTimer = null
            showNow(overlay, button, content)
        }, SHOW_DELAY_MS)
    })

    overlay.addEventListener('pointerleave', () => hideTooltip())
    overlay.addEventListener(
        'pointerdown',
        (event) => {
            // Подсказка о сохранении текста пояснение, а не действие: клик по значку её не прячет.
            if (event.target instanceof Element && event.target.closest('#hokensync-memory-status')) return

            hideTooltip()
        },
        true,
    )
    overlay.addEventListener('wheel', () => hideTooltip(), { capture: true, passive: true })
}
