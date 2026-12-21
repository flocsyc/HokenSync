import { formatTime, parseLrc, SECTION_LABELS } from '../lyrics'
import { getProgressSeconds, isPlaying, pause } from '../pulsesync'
import {
    ensureEndMarker,
    getBreakAfterLineIndex,
    getEndMarkerIndex,
    getLastTextLineIndex,
    removeBreakMarker,
    shiftAllTimes,
} from '../sync'
import { deleteDraft, getSavedLyrics, type SavedLyrics } from '../storage'
import { buildMarkLines, isMarked, type MarkLine } from '../word-marks'
import { startWordSync } from './word-sync-screen'
import { createButton, setContent, setStatus } from './common'
import { uiState } from './state'
import { showToast } from './toast'
import { startBreakForLine } from './break-screen'
import { rememberReviewLine, renderReviewScreen, startReviewPreview } from './review-screen'
import { clearPreviewTimers } from './state'
import { saveCurrentLyrics } from './editor'
import { showDeleteConfirm } from './confirm-dialog'
import { createLineInput, insertLineAfter, insertSectionBefore, removeLine, removeSectionAt, replaceSection } from './line-edit'
import { openChoiceMenu, type ChoiceItem } from './choice-menu'
import { ICONS } from './icons'

import { t, tLabel } from '../i18n'
export function startSavedResync(saved: SavedLyrics): void {
    const lines = parseLrc(saved.lrc)

    if (!lines.length || !uiState.currentTrack) return

    clearPreviewTimers()

    uiState.syncLines = lines.map((line) => ({ ...line }))
    uiState.sections = (saved.sections ?? []).map((mark) => ({ ...mark }))
    uiState.syncIndex = 0
    uiState.reviewIndex = 0

    deleteDraft(uiState.currentTrack.artist, uiState.currentTrack.title)
    renderResyncList()
}

// После правки список строится заново; положение прокрутки запоминаем, чтобы он не прыгал наверх.
let pendingScrollTop = 0

function rememberScroll(): void {
    pendingScrollTop = document.getElementById('hokensync-resync-list')?.scrollTop ?? 0
}

function createToolButton(kind: 'add' | 'remove', onClick: () => void): HTMLButtonElement {
    const button = createButton('', onClick, `hokensync-tool-btn ${kind === 'add' ? 'hokensync-tool-add' : 'hokensync-tool-delete'}`)

    button.innerHTML = kind === 'add' ? ICONS.plus : ICONS.trash
    button.setAttribute('aria-label', kind === 'add' ? t('Добавить после этой строки') : t('Удалить строку'))

    return button
}

function beginInsertAfter(row: HTMLElement, index: number): void {
    if (document.querySelector('.hokensync-resync-new')) return

    const newRow = document.createElement('div')
    newRow.className = 'hokensync-resync-row hokensync-resync-new'

    const number = document.createElement('div')
    number.className = 'hokensync-resync-num'

    const time = document.createElement('div')
    time.className = 'hokensync-resync-time'
    time.textContent = t('новая')

    const cell = document.createElement('div')
    cell.className = 'hokensync-resync-text'

    const input = createLineInput(
        '',
        t('Текст новой строки, Enter — добавить'),
        (value) => {
            rememberScroll()

            const created = insertLineAfter(index, value)

            // Новая строка получает время «посередине», его сразу можно поправить на слух.
            if (created >= 0) startResyncLine(created)
            else renderResyncList()
        },
        () => {
            rememberScroll()
            renderResyncList()
        },
    )

    cell.appendChild(input)
    newRow.appendChild(number)
    newRow.appendChild(time)
    newRow.appendChild(cell)
    row.after(newRow)
    input.focus()
}

// «+»: добавить строку после этой или метку части перед ней.
// Значок поворачивается в крестик, пока меню открыто (класс is-open ставит choice-menu).
function openAddMenu(anchor: HTMLElement, row: HTMLElement, index: number): void {
    const items: ChoiceItem[] = [
        {
            label: t('Добавить строку ниже'),
            plain: true,
            onPick: () => beginInsertAfter(row, index),
        },
        { label: t('Метка части — над этой строкой'), heading: true, separator: true, onPick: () => {} },
        ...SECTION_LABELS.map((label) => ({
            label,
            onPick: () => {
                rememberScroll()
                insertSectionBefore(index, label)
                renderResyncList()
            },
        })),
    ]

    openChoiceMenu(anchor, items)
}

function openChangeLabelMenu(anchor: HTMLElement, position: number): void {
    const current = uiState.sections[position]?.label ?? ''

    openChoiceMenu(
        anchor,
        [
            { label: t('Сейчас: {value}', { value: tLabel(current) }), heading: true, onPick: () => {} },
            ...SECTION_LABELS.map((label) => ({
                label,
                onPick: () => {
                    rememberScroll()
                    replaceSection(position, label)
                    renderResyncList()
                },
            })),
        ],
    )
}

function confirmRemove(index: number): void {
    const line = uiState.syncLines[index]

    if (!line) return

    showDeleteConfirm(
        () => {
            rememberScroll()
            removeLine(index)
            renderResyncList()
        },
        {
            title: t('Удалить строку?'),
            descriptionBefore: t('Строка '),
            highlightedText: `«${line.text}»`,
            descriptionAfter: t(' будет удалена из текста.'),
            icon: '🥺',
        },
    )
}

function createSectionRow(position: number): HTMLElement {
    const row = document.createElement('div')
    row.className = 'hokensync-resync-section'

    const icon = document.createElement('span')
    icon.className = 'hokensync-resync-section-icon'
    icon.innerHTML = ICONS.tag

    const label = document.createElement('span')
    label.className = 'hokensync-resync-section-label'
    label.textContent = tLabel(uiState.sections[position].label)

    const line = document.createElement('span')
    line.className = 'hokensync-resync-section-line'

    const tools = document.createElement('div')
    tools.className = 'hokensync-resync-section-tools'

    const change = createButton('', () => openChangeLabelMenu(change, position), 'hokensync-tool-btn hokensync-tool-label')
    change.innerHTML = ICONS.pencil
    change.setAttribute('aria-label', t('Изменить метку'))

    const remove = createButton('', () => {
        rememberScroll()
        removeSectionAt(position)
        renderResyncList()
    }, 'hokensync-tool-btn hokensync-tool-delete hokensync-tool-section')
    remove.innerHTML = ICONS.trash
    remove.setAttribute('aria-label', t('Удалить метку'))

    tools.appendChild(change)
    tools.appendChild(remove)

    row.appendChild(icon)
    row.appendChild(label)
    row.appendChild(line)
    row.appendChild(tools)

    return row
}

// Панель «Сместить все таймкоды»: число секунд со знаком, быстрые кнопки и предпросмотр результата.
function createShiftPanel(): { element: HTMLElement; toggle: () => void } {
    const panel = document.createElement('div')
    const title = document.createElement('div')
    const row = document.createElement('div')
    const input = document.createElement('input')
    const unit = document.createElement('span')
    const info = document.createElement('div')

    panel.id = 'hokensync-shift-panel'
    panel.hidden = true

    title.className = 'hokensync-shift-title'
    title.textContent = t('Сместить все таймкоды')

    row.className = 'hokensync-shift-row'

    input.type = 'text'
    input.inputMode = 'decimal'
    input.className = 'hokensync-line-input hokensync-shift-input'
    input.placeholder = '0.00'
    input.autocomplete = 'off'
    input.spellcheck = false

    unit.className = 'hokensync-shift-unit'
    unit.textContent = t('с')

    info.className = 'hokensync-shift-info'

    const parseDelta = (): number | null => {
        const text = input.value.trim().replace(',', '.').replace(/^\+/, '')

        if (!text) return null

        const value = Number(text)

        return Number.isFinite(value) ? value : null
    }

    const signed = (value: number): string => `${value > 0 ? '+' : '−'}${Math.abs(value).toFixed(2)} ${t('с')}`

    const apply = createButton(t('Сместить'), () => submit(), 'primary')
    const cancel = createButton(t('Отмена'), () => {
        panel.hidden = true
    })

    const refreshInfo = (): void => {
        const delta = parseDelta()
        const times = uiState.syncLines
            .map((line) => line.time)
            .filter((time): time is number => typeof time === 'number')

        info.classList.remove('bad', 'warn')

        if (delta === null || !times.length) {
            info.textContent = t('Введи число секунд: положительное сдвигает текст позже, отрицательное — раньше.')
            apply.disabled = true
            return
        }

        const first = Math.min(...times)
        const last = Math.max(...times)

        if (first + delta < -0.0001) {
            info.textContent = t('Так нельзя: самый ранний таймкод {time} уйдёт раньше начала трека. Больше можно сдвинуть назад на {value} с.', { time: formatTime(first), value: first.toFixed(2) })
            info.classList.add('bad')
            apply.disabled = true
            return
        }

        const duration = uiState.currentTrack?.duration
        const over = typeof duration === 'number' && duration > 0 && last + delta > duration

        info.textContent =
            t('Первый таймкод: {a} → {b}. Последний: {c} → {d}.', { a: formatTime(first), b: formatTime(first + delta), c: formatTime(last), d: formatTime(last + delta) }) +
            (over ? t(' Последний таймкод выйдет за конец трека.') : '')

        if (over) info.classList.add('warn')

        apply.disabled = delta === 0
    }

    const submit = (): void => {
        const delta = parseDelta()

        if (delta === null || delta === 0) return

        if (!shiftAllTimes(uiState.syncLines, delta)) {
            showToast('Сдвиг невозможен', 'warning', t('Самый ранний таймкод ушёл бы раньше начала трека.'))
            return
        }

        saveResyncLyrics()
        showToast('Таймкоды сдвинуты', 'success', t('Все метки времени сдвинуты на {value}.', { value: signed(delta) }))
        rememberScroll()
        renderResyncList()
    }

    // Быстрые кнопки прибавляют шаг к тому, что уже введено.
    for (const step of [-1, -0.5, -0.1, 0.1, 0.5, 1]) {
        row.appendChild(
            createButton(step > 0 ? `+${step}` : `−${Math.abs(step)}`, () => {
                const next = Math.round(((parseDelta() ?? 0) + step) * 100) / 100

                input.value = String(next)
                refreshInfo()
                input.focus()
            }),
        )

        if (step === -0.1) {
            row.appendChild(input)
            row.appendChild(unit)
        }
    }

    const actions = document.createElement('div')

    actions.className = 'hokensync-shift-actions'
    actions.appendChild(apply)
    actions.appendChild(cancel)
    row.appendChild(actions)

    input.addEventListener('input', refreshInfo)
    input.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') {
            event.preventDefault()
            event.stopPropagation()
            submit()
        } else if (event.key === 'Escape') {
            event.preventDefault()
            event.stopPropagation()
            panel.hidden = true
        }
    })

    panel.appendChild(title)
    panel.appendChild(row)
    panel.appendChild(info)

    refreshInfo()

    return {
        element: panel,
        toggle: () => {
            panel.hidden = !panel.hidden

            if (!panel.hidden) {
                refreshInfo()
                input.focus()
                input.select()
            }
        },
    }
}

export function renderResyncList(): void {
    if (!uiState.content) return

    // Вернулись с правки строки или проигрыша: список должен открыться на этой строке, а не в начале.
    const cameFromEditing =
        uiState.currentMode === 'resync-review' || uiState.currentMode === 'resync-break'

    uiState.currentMode = 'resync'
    setContent()

    // Единый редактор: время строк и слова правятся здесь же. Слова доступны у своего текста (не у найденного).
    const track = uiState.currentTrack
    const savedText = uiState.editingFound || !track ? null : getSavedLyrics(track.title, track.artist)
    const wordLines: MarkLine[] = savedText ? buildMarkLines(savedText.lrc, savedText.words, track?.duration, savedText.skippedLines) : []
    const wordLineAt = (time: number | null): MarkLine | undefined =>
        typeof time === 'number' ? wordLines.find((item) => Math.abs(item.start - time) < 0.05) : undefined

    const status = setStatus(
        savedText
            ? t('Выбери строку для правки, поставь точку начала проигрыша или размечай слова. Слова размечены у строк с пометкой.')
            : t('Выбери строку для правки или поставь точку начала проигрыша. В проигрыше текст подсвечиваться не будет.'),
    )

    const list = document.createElement('div')
    list.id = 'hokensync-resync-list'
    list.addEventListener('wheel', (event) => event.stopPropagation(), { passive: true })

    // Кнопка на всю ширину: новая строка появляется в самом начале текста, над всеми таймкодами.
    const startButton = createButton('', () => beginInsertAfter(startButton, -1), 'hokensync-resync-start')
    const startLabel = document.createElement('span')
    startLabel.className = 'hokensync-resync-start-label'
    startLabel.innerHTML = ICONS.plus
    startLabel.appendChild(document.createTextNode(t('Добавить строку в начало')))
    startButton.replaceChildren(startLabel)

    list.appendChild(startButton)

    // Конец последней строки показывается внутри самой строки, отдельной строкой «проигрыш» он не выводится.
    const endIndex = getEndMarkerIndex(uiState.syncLines)
    const lastTextIndex = getLastTextLineIndex(uiState.syncLines)
    const appendSections = (before: number): void => {
        uiState.sections.forEach((mark, position) => {
            if (mark.before === before) list.appendChild(createSectionRow(position))
        })
    }

    let ordinal = 0

    uiState.syncLines.forEach((line, index) => {
        if (index === endIndex) return

        if (!line.isBreak) {
            appendSections(ordinal)
            ordinal += 1
        }

        const row = document.createElement('div')
        row.className = line.isBreak
            ? 'hokensync-resync-row hokensync-resync-break-row'
            : 'hokensync-resync-row'
        row.dataset.lineIndex = String(index)

        const number = document.createElement('div')
        number.className = 'hokensync-resync-num'
        number.textContent = line.isBreak ? '' : String(ordinal)

        const time = document.createElement('div')
        time.className = 'hokensync-resync-time'
        time.textContent = formatTime(line.time ?? 0)

        const text = document.createElement('div')
        text.className = 'hokensync-resync-text'
        text.textContent = line.isBreak
            ? t('♫  ПРОИГРЫШ — подсветка выключена')
            : line.text

        if (index === lastTextIndex) {
            const endLabel = document.createElement('div')
            endLabel.className = 'hokensync-resync-end'
            endLabel.textContent = endIndex >= 0
                ? t('Конец: {time}', { time: formatTime(uiState.syncLines[endIndex].time ?? 0) })
                : t('Конец не задан')
            text.appendChild(endLabel)
        }

        row.appendChild(number)
        row.appendChild(time)
        row.appendChild(text)

        if (line.isBreak) {
            const removeButton = createButton(
                t('Удалить'),
                () => {
                    rememberScroll()
                    removeBreakMarker(uiState.syncLines, index)
                    saveResyncLyrics()
                    showToast('Проигрыш удалён', 'delete', t('Подсветка строки снова продлится до следующей.'))
                    renderResyncList()
                },
                'danger hokensync-resync-delete',
            )

            setFixedActionWidth(removeButton)
            row.appendChild(removeButton)
        } else {
            const actions = document.createElement('div')
            actions.className = 'hokensync-resync-actions'

            const editButton = createButton(
                t('Изменить'),
                () => startResyncLine(index),
                'hokensync-resync-edit',
            )
            setFixedActionWidth(editButton)
            actions.appendChild(editButton)

            const wordLine = savedText ? wordLineAt(line.time) : undefined

            if (savedText && wordLine) {
                const wordsButton = createButton(
                    t('Слова'),
                    () => {
                        if (isPlaying()) pause()

                        startWordSync(getSavedLyrics(track!.title, track!.artist) ?? savedText, line.time ?? undefined, true)
                    },
                    isMarked(wordLine) || wordLine.skipped ? 'break-edit' : '',
                )

                wordsButton.title = isMarked(wordLine) ? t('Слова размечены') : wordLine.skipped ? t('Без слов') : t('Слова не размечены')
                setFixedActionWidth(wordsButton)
                actions.appendChild(wordsButton)
            }

            if (index === lastTextIndex) {
                const endButton = createButton(
                    endIndex >= 0 ? t('Изменить конец') : t('Задать конец'),
                    startResyncEnd,
                    endIndex >= 0 ? 'break-edit' : '',
                )
                setFixedActionWidth(endButton)
                actions.appendChild(endButton)
            } else {
                const existingBreak = getBreakAfterLineIndex(uiState.syncLines, index) >= 0
                const breakButton = createButton(
                    existingBreak ? t('Изменить проигрыш') : t('♫ Проигрыш после'),
                    () => startBreakForLine(index, 'resync'),
                    existingBreak ? 'break-edit' : '',
                )
                setFixedActionWidth(breakButton)
                actions.appendChild(breakButton)
            }

            const tools = document.createElement('div')
            tools.className = 'hokensync-resync-tools'

            const addButton = createToolButton('add', () => openAddMenu(addButton, row, index))

            tools.appendChild(addButton)
            tools.appendChild(createToolButton('remove', () => confirmRemove(index)))
            actions.appendChild(tools)

            row.appendChild(actions)
        }

        list.appendChild(row)
    })

    appendSections(ordinal)

    const shiftPanel = createShiftPanel()

    const buttons = document.createElement('div')
    buttons.id = 'hokensync-buttons'
    if (savedText && wordLines.length) {
        buttons.appendChild(
            createButton(
                t('Разметить слова'),
                () => {
                    if (isPlaying()) pause()

                    startWordSync(getSavedLyrics(track!.title, track!.artist) ?? savedText, undefined, true)
                },
                'primary',
            ),
        )
    }

    buttons.appendChild(createButton(t('Сместить все таймкоды'), shiftPanel.toggle))
    buttons.appendChild(createButton(t('Назад к тексту'), () => uiState.navigation.showTextEditor(), 'ml-auto'))

    uiState.content.appendChild(status)
    uiState.content.appendChild(shiftPanel.element)
    uiState.content.appendChild(list)
    uiState.content.appendChild(buttons)

    const restoredScroll = pendingScrollTop > 0

    list.scrollTop = pendingScrollTop
    pendingScrollTop = 0

    if (cameFromEditing) {
        revealEditedRow(list, lastTextIndex)
        // Если окно ещё не успело разметиться (высота списка 0), повторяем после отрисовки.
        if (!list.clientHeight) window.requestAnimationFrame(() => revealEditedRow(list, lastTextIndex))
    } else if (!restoredScroll) {
        // Список открыт из меню: показываем строки рядом с тем местом песни, где сейчас играет трек.
        revealPlaybackRow(list)
        if (!list.clientHeight) window.requestAnimationFrame(() => revealPlaybackRow(list))
    }
}

// Прокручивает список к строке с ближайшим к текущему моменту песни таймкодом (в самом начале песни остаётся наверху).
function revealPlaybackRow(list: HTMLElement): void {
    const position = getProgressSeconds()

    if (position === null || position < 1) return

    let nearest: HTMLElement | null = null
    let distance = Number.POSITIVE_INFINITY

    for (const row of Array.from(list.querySelectorAll<HTMLElement>('[data-line-index]'))) {
        const time = uiState.syncLines[Number(row.dataset.lineIndex)]?.time

        if (typeof time !== 'number') continue

        if (Math.abs(time - position) < distance) {
            distance = Math.abs(time - position)
            nearest = row
        }
    }

    if (!nearest) return

    const row: HTMLElement = nearest
    const offset = row.getBoundingClientRect().top - list.getBoundingClientRect().top

    list.scrollTop += offset - list.clientHeight / 2 + row.offsetHeight / 2

    row.classList.add('hokensync-resync-row-flash')
    window.setTimeout(() => row.classList.remove('hokensync-resync-row-flash'), 1400)
}

// Прокручивает список к строке, которую только что правили, и коротко подсвечивает её.
function revealEditedRow(list: HTMLElement, lastTextIndex: number): void {
    const wanted =
        list.querySelector<HTMLElement>(`[data-line-index="${uiState.reviewIndex}"]`) ??
        list.querySelector<HTMLElement>(`[data-line-index="${lastTextIndex}"]`)

    if (!wanted) return

    const offset = wanted.getBoundingClientRect().top - list.getBoundingClientRect().top

    list.scrollTop += offset - list.clientHeight / 2 + wanted.offsetHeight / 2

    wanted.classList.add('hokensync-resync-row-flash')
    window.setTimeout(() => wanted.classList.remove('hokensync-resync-row-flash'), 1400)
}

function setFixedActionWidth(button: HTMLButtonElement): void {
    button.style.flex = '0 0 140px'
    button.style.width = '140px'
    button.style.minWidth = '140px'
    button.style.maxWidth = '140px'
}

function saveResyncLyrics(): void {
    if (!uiState.currentTrack) return

    saveCurrentLyrics()
}

export function startResyncLine(index: number): void {
    if (!uiState.syncLines[index]) return

    if (isPlaying()) pause()

    clearPreviewTimers()
    uiState.reviewIndex = index
    rememberReviewLine()

    renderReviewScreen(true)
    window.setTimeout(() => startReviewPreview(), 50)
}

export function startResyncEnd(): void {
    if (isPlaying()) pause()

    clearPreviewTimers()

    const index = ensureEndMarker(uiState.syncLines, null, uiState.currentTrack?.duration)

    if (index < 0) return

    uiState.reviewIndex = index
    rememberReviewLine()

    renderReviewScreen(true)
    window.setTimeout(() => startReviewPreview(), 50)
}
