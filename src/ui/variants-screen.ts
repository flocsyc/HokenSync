import { toEnhancedLrc, type WordLine } from '../lyricsfile'
import { downloadLyricsFile } from './saved-texts'
import { parseLrc } from '../lyrics'
import { createButton, setContent } from './common'
import { uiState } from './state'

import { t } from '../i18n'
import { getHokenSettings } from '../hoken-settings'
// Одна версия текста для сравнения: найденная в LRCLIB или уже подставленная автоматически.
export interface VersionCard {
    plain: string
    synced: string
    // Пословная разметка версии (если есть в LRCLIB).
    words?: WordLine[]
    trackName: string
    artistName: string
    duration?: number
    // Откуда версия: «LRCLIB» или пояснение про уже подставленный текст.
    origin: string
    // Название, исполнитель и длительность совпадают, HokenSync подставил бы её сам.
    confident: boolean
    // Этот текст сейчас подставлен автоматически.
    current: boolean
    // Сколько одинаковых версий объединено с этой (показаны один раз).
    copies?: number
    // Как называются объединённые записи, если название или исполнитель у них другие.
    alsoNamed?: string[]
}

export interface VersionsScreenOptions {
    track: { title: string; baseTitle?: string; artist: string; duration?: number; version?: string }
    cards: VersionCard[]
    hasText: boolean
    onInsert: (plain: string) => void
    onImportSynced: (synced: string) => void
    // Версию выбрали как найденный текст (его подставляет плеер).
    onUseAsFound: (card: VersionCard) => void
    // 'own' — экран открыт из «Свой текст» (можно вставить текст и сделать его своим), 'found' — из «Найденный текст».
    mode?: 'own' | 'found'
    onBack: () => void
}

interface Analysis {
    lines: string[]
    // Время начала каждой строки (у версий с таймкодами), иначе null.
    times: Array<number | null>
    // Строки для сравнения: без регистра и знаков препинания, слова в скобках учитываются.
    fullKeys: string[]
    breaks: number
    firstTime: number | null
    lastTime: number | null
    brackets: number
    samples: string[]
}

// Одно место, где версия расходится с первой: строки только в №1 и строки только в этой версии.
interface DiffHunk {
    cardStart: number
    removed: string[]
    added: string[]
}

interface DiffResult {
    hunks: DiffHunk[]
    common: number
    similar: number
}

interface WordPart {
    text: string
    changed: boolean
}

const BRACKET_PATTERN = /\([^)]*\)|\[[^\]]*\]/g
const BRACKET_SPLIT = /(\([^)]*\)|\[[^\]]*\])/
const BRACKET_WHOLE = /^(?:\([^)]*\)|\[[^\]]*\])$/

// Сколько мест и строк показываем, чтобы список не разрастался.
const MAX_HUNKS = 12
const MAX_POSITIONS = 4

function normalizeText(value: string): string {
    return value.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')
}

function clock(seconds: number): string {
    const safe = Math.max(0, Math.round(seconds))

    return `${Math.floor(safe / 60)}:${String(safe % 60).padStart(2, '0')}`
}

function shorten(text: string, limit = 36): string {
    return text.length > limit ? `${text.slice(0, limit - 1)}…` : text
}

function pluralLines(value: number): string {
    const { language } = getHokenSettings()

    if (language === 'en') return value === 1 ? 'line' : 'lines'
    if (language === 'zh') return '行'

    const last = value % 10
    const lastTwo = value % 100

    if (lastTwo >= 11 && lastTwo <= 14) return 'строк'
    if (last === 1) return 'строка'
    if (last >= 2 && last <= 4) return 'строки'

    return 'строк'
}

function pluralPlaces(value: number): string {
    const { language } = getHokenSettings()

    if (language === 'en') return value === 1 ? 'place' : 'places'
    if (language === 'zh') return '处'

    const last = value % 10
    const lastTwo = value % 100

    if (lastTwo >= 11 && lastTwo <= 14) return 'мест'
    if (last === 1) return 'место'
    if (last >= 2 && last <= 4) return 'места'

    return 'мест'
}

function analyze(card: VersionCard): Analysis {
    const parsed = card.synced ? parseLrc(card.synced) : []
    const textLines = parsed.filter((line) => !line.isBreak)
    const lines = card.synced
        ? textLines.map((line) => line.text)
        : card.plain.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)

    // Пустая метка в самом конце — конец последней строки, а не проигрыш.
    const lastIsBreak = parsed.length > 0 && Boolean(parsed[parsed.length - 1].isBreak)
    const breaks = Math.max(0, parsed.filter((line) => line.isBreak).length - (lastIsBreak ? 1 : 0))

    const samples: string[] = []
    let brackets = 0

    for (const line of lines) {
        const found = line.match(BRACKET_PATTERN)

        if (!found) continue

        brackets += 1

        for (const part of found) {
            if (samples.length < 3 && !samples.includes(part)) samples.push(part)
        }
    }

    return {
        lines,
        times: card.synced ? textLines.map((line) => line.time) : lines.map(() => null),
        fullKeys: lines.map(normalizeText),
        breaks,
        firstTime: textLines.length ? textLines[0].time : null,
        lastTime: textLines.length ? textLines[textLines.length - 1].time : null,
        brackets,
        samples,
    }
}

// Две версии одинаковы по содержимому: строки текста, проигрыши и таймкоды (до полсекунды).
// Название, исполнитель и длительность в записи LRCLIB бывают разными, а сам текст тот же: такие версии показываем один раз.
function isSameVersion(a: VersionCard, x: Analysis, b: VersionCard, y: Analysis): boolean {
    if (Boolean(a.synced) !== Boolean(b.synced)) return false
    if (x.breaks !== y.breaks) return false
    if (x.fullKeys.length !== y.fullKeys.length) return false
    if (x.fullKeys.some((key, index) => key !== y.fullKeys[index])) return false

    // Таймкоды, которые отличаются меньше чем на полсекунды, на слух не различить.
    return x.times.every((time, index) => {
        const other = y.times[index]

        return time === null || other === null || other === undefined || Math.abs(time - other) <= 0.5
    })
}

// Одинаковые по содержимому версии показываем один раз.
export function mergeIdenticalVersions(cards: VersionCard[]): VersionCard[] {
    const result: Array<{ card: VersionCard; data: Analysis }> = []

    for (const card of cards) {
        const data = analyze(card)
        const twin = result.find((item) => isSameVersion(item.card, item.data, card, data))

        if (!twin) {
            result.push({ card: { ...card, copies: 0, alsoNamed: [] }, data })
            continue
        }

        twin.card.copies = (twin.card.copies ?? 0) + 1

        const label = `${card.artistName} — ${card.trackName}`

        if (label !== `${twin.card.artistName} — ${twin.card.trackName}` && !twin.card.alsoNamed?.includes(label)) {
            twin.card.alsoNamed?.push(label)
        }

        // Пометка «Сейчас подставлено» и уверенное совпадение не должны пропасть при объединении.
        if (card.current && !twin.card.current) {
            twin.card.current = true
            twin.card.origin = card.origin
        }

        if (card.confident) twin.card.confident = true
        if (card.words && !twin.card.words) twin.card.words = card.words
    }

    return result.map((item) => item.card)
}

// Общая подпоследовательность двух списков: пары индексов совпавших элементов.
function lcsMatches(a: string[], b: string[]): Array<[number, number]> {
    const table: number[][] = []

    for (let i = 0; i <= a.length; i += 1) {
        table.push(new Array<number>(b.length + 1).fill(0))
    }

    for (let i = a.length - 1; i >= 0; i -= 1) {
        for (let j = b.length - 1; j >= 0; j -= 1) {
            table[i][j] = a[i] === b[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1])
        }
    }

    const matches: Array<[number, number]> = []
    let i = 0
    let j = 0

    while (i < a.length && j < b.length) {
        if (a[i] === b[j]) {
            matches.push([i, j])
            i += 1
            j += 1
        } else if (table[i + 1][j] >= table[i][j + 1]) {
            i += 1
        } else {
            j += 1
        }
    }

    return matches
}

// Места, где версия расходится с первой в списке.
function buildHunks(reference: Analysis, data: Analysis): DiffResult {
    const matches = lcsMatches(reference.fullKeys, data.fullKeys)
    const hunks: DiffHunk[] = []
    let refPos = 0
    let cardPos = 0

    const flush = (refEnd: number, cardEnd: number): void => {
        if (refEnd > refPos || cardEnd > cardPos) {
            hunks.push({
                cardStart: cardPos,
                removed: reference.lines.slice(refPos, refEnd),
                added: data.lines.slice(cardPos, cardEnd),
            })
        }
    }

    for (const [refIndex, cardIndex] of matches) {
        flush(refIndex, cardIndex)
        refPos = refIndex + 1
        cardPos = cardIndex + 1
    }

    flush(reference.lines.length, data.lines.length)

    return {
        hunks,
        common: matches.length,
        similar: matches.length / Math.max(1, reference.lines.length, data.lines.length),
    }
}

// Какие слова в строке изменились (для подчёркивания).
function diffWords(from: string, to: string): { from: WordPart[]; to: WordPart[] } {
    const a = from.split(/\s+/).filter(Boolean)
    const b = to.split(/\s+/).filter(Boolean)
    const matches = lcsMatches(a.map(normalizeText), b.map(normalizeText))
    const keptA = new Set(matches.map((pair) => pair[0]))
    const keptB = new Set(matches.map((pair) => pair[1]))

    return {
        from: a.map((word, index) => ({ text: word, changed: !keptA.has(index) })),
        to: b.map((word, index) => ({ text: word, changed: !keptB.has(index) })),
    }
}

type VersionFormat = 'text' | 'lrc' | 'ttml'

function formatOf(card: VersionCard): VersionFormat {
    if (!card.synced) return 'text'

    return card.words?.length ? 'ttml' : 'lrc'
}

// Плашка формата рядом с названием: TEXT (серая) — без таймкодов, LRC (фиолетовая) — подсвечивается строка,
// TTML (радужная) — подсвечиваются слова. Все переливаются; при наведении пишется, что это значит.
function createFormatBadge(card: VersionCard): HTMLButtonElement {
    const format = formatOf(card)
    const badge = document.createElement('button')

    badge.type = 'button'
    badge.className = `hokensync-format-badge ${format}`
    badge.textContent = format.toUpperCase()
    badge.dataset.hsTipTitle = format.toUpperCase()
    badge.dataset.hsTip =
        format === 'text'
            ? t('Не имеет временных меток, только текст.')
            : format === 'lrc'
              ? t('Временные метки на каждой строке: подсвечивается строка целиком.')
              : t('Пословные временные метки: подсвечивается каждое слово по ходу пения.')
    // Плашка только подсказывает: нажатие ничего не делает и не доходит до карточки.
    badge.addEventListener('click', (event) => event.stopPropagation())

    return badge
}

// Что и в каком файле сохраняется: TEXT — .txt, LRC — .lrc, TTML — .lrc с метками на каждом слове (Enhanced LRC).
function createDownloadButton(card: VersionCard, track: { artist: string; title: string }): HTMLButtonElement {
    const format = formatOf(card)
    const artist = card.artistName || track.artist
    const title = card.trackName || track.title
    const button = createButton(t('Скачать'), () => {
        if (format === 'text') void downloadLyricsFile(artist, title, card.plain, 'txt')
        else if (format === 'ttml') void downloadLyricsFile(artist, title, toEnhancedLrc(card.synced, card.words ?? []), 'lrc')
        else void downloadLyricsFile(artist, title, card.synced, 'lrc')
    }, 'hokensync-version-download')

    button.dataset.hsTipTitle = format === 'text' ? t('Скачать TXT') : t('Скачать LRC')
    button.dataset.hsTip =
        format === 'text'
            ? t('Сохранить текст без таймкодов в файл .txt.')
            : format === 'lrc'
              ? t('Сохранить текст с таймкодами строк в файл .lrc.')
              : t('Сохранить файл .lrc с метками на каждом слове (Enhanced LRC).')

    return button
}

function createChip(text: string, tone: '' | 'ok' | 'warn' = ''): HTMLSpanElement {
    const chip = document.createElement('span')

    chip.className = tone ? `hokensync-version-chip ${tone}` : 'hokensync-version-chip'
    chip.textContent = text

    return chip
}

// Первые строки текста; слова в скобках подсвечены, чтобы было видно, чем версии различаются.
function createPreview(lines: string[]): HTMLElement {
    const preview = document.createElement('div')

    preview.className = 'hokensync-version-preview'

    for (const line of lines.slice(0, 3)) {
        const row = document.createElement('div')

        for (const part of line.split(BRACKET_SPLIT)) {
            if (!part) continue

            if (BRACKET_WHOLE.test(part)) {
                const paren = document.createElement('span')

                paren.className = 'hokensync-version-paren'
                paren.textContent = part
                row.appendChild(paren)
            } else {
                row.appendChild(document.createTextNode(part))
            }
        }

        preview.appendChild(row)
    }

    if (lines.length > 3) {
        const more = document.createElement('div')

        more.textContent = '…'
        preview.appendChild(more)
    }

    return preview
}

// Чем версия отличается от первой в списке (кратко).
function describeDifference(card: VersionCard, data: Analysis, reference: { card: VersionCard; data: Analysis }, diff: DiffResult): string {
    const parts: string[] = []

    if (normalizeText(card.trackName) !== normalizeText(reference.card.trackName)) parts.push(t('другое название'))

    if (Boolean(card.synced) !== Boolean(reference.card.synced)) {
        parts.push(card.synced ? t('есть таймкоды') : t('нет таймкодов'))
    }

    if (data.firstTime !== null && reference.data.firstTime !== null) {
        const shift = data.firstTime - reference.data.firstTime

        if (Math.abs(shift) >= 1) {
            parts.push(t(shift > 0 ? t('текст начинается на {n} с позже') : t('текст начинается на {n} с раньше'), { n: Math.round(Math.abs(shift)) }))
        }
    }

    if (card.synced && reference.card.synced && data.breaks !== reference.data.breaks) {
        parts.push(t('проигрышей {a} вместо {b}', { a: data.breaks, b: reference.data.breaks }))
    }

    if (data.brackets !== reference.data.brackets) {
        parts.push(data.brackets > reference.data.brackets ? t('больше слов в скобках') : t('меньше слов в скобках'))
    }

    if (diff.similar < 0.3) {
        parts.push(t('текст совсем другой'))
    } else {
        let changed = 0
        let added = 0
        let removed = 0

        for (const hunk of diff.hunks) {
            const pair = Math.min(hunk.removed.length, hunk.added.length)

            changed += pair
            added += hunk.added.length - pair
            removed += hunk.removed.length - pair
        }

        if (changed) parts.push(t('изменено {n} {unit}', { n: changed, unit: pluralLines(changed) }))
        if (added) parts.push(t('добавлено {n} {unit}', { n: added, unit: pluralLines(added) }))
        if (removed) parts.push(t('нет {n} {unit}', { n: removed, unit: pluralLines(removed) }))
        if (!changed && !added && !removed) parts.push(t('текст тот же'))
    }

    return (reference.card.current ? t('Чем отличается от текущей (№1): {parts}', { parts: parts.join(' · ') }) : t('Чем отличается от №1: {parts}', { parts: parts.join(' · ') }))
}

function appendWords(target: HTMLElement, parts: WordPart[]): void {
    parts.forEach((part, index) => {
        if (index > 0) target.appendChild(document.createTextNode(' '))

        if (part.changed) {
            const word = document.createElement('span')

            word.className = 'hokensync-diff-word'
            word.textContent = part.text
            target.appendChild(word)
        } else {
            target.appendChild(document.createTextNode(part.text))
        }
    })
}

function createDiffRow(kind: 'del' | 'add', who: string, parts: WordPart[]): HTMLElement {
    const row = document.createElement('div')
    const mark = document.createElement('span')
    const label = document.createElement('span')
    const text = document.createElement('span')

    row.className = `hokensync-diff-row ${kind}`
    mark.className = 'hokensync-diff-mark'
    mark.textContent = kind === 'del' ? '−' : '+'
    label.className = 'hokensync-diff-who'
    label.textContent = who
    text.className = 'hokensync-diff-text'
    appendWords(text, parts)

    row.appendChild(mark)
    row.appendChild(label)
    row.appendChild(text)

    return row
}

// Одно место расхождения: где оно (строка, время, что стоит перед ним) и сами строки.
function createHunk(hunk: DiffHunk, cardNumber: number, data: Analysis): HTMLElement {
    const item = document.createElement('div')
    const where = document.createElement('div')

    item.className = 'hokensync-diff-hunk'
    where.className = 'hokensync-diff-where'

    const first = hunk.cardStart
    const count = hunk.added.length
    let place: string

    if (count === 0) {
        place = first === 0 ? t('В самом начале') : first >= data.lines.length ? t('В самом конце') : t('Между строками {a} и {b}', { a: first, b: first + 1 })
    } else {
        place = count === 1 ? t('Строка {n}', { n: first + 1 }) : t('Строки {a}–{b}', { a: first + 1, b: first + count })
    }

    const time = data.times[Math.min(first, data.times.length - 1)]
    const previous = first > 0 ? data.lines[first - 1] : ''

    where.textContent = [
        place,
        typeof time === 'number' ? clock(time) : '',
        previous ? t('после «{line}»', { line: shorten(previous) }) : '',
    ].filter(Boolean).join(' · ')

    item.appendChild(where)

    const total = Math.max(hunk.removed.length, hunk.added.length)
    const shown = Math.min(total, MAX_POSITIONS)

    for (let index = 0; index < shown; index += 1) {
        const before = hunk.removed[index]
        const after = hunk.added[index]

        if (before !== undefined && after !== undefined) {
            const words = diffWords(before, after)

            item.appendChild(createDiffRow('del', '№1', words.from))
            item.appendChild(createDiffRow('add', `№${cardNumber}`, words.to))
        } else if (before !== undefined) {
            item.appendChild(createDiffRow('del', '№1', [{ text: before, changed: false }]))
        } else if (after !== undefined) {
            item.appendChild(createDiffRow('add', `№${cardNumber}`, [{ text: after, changed: false }]))
        }
    }

    if (total > shown) {
        const more = document.createElement('div')

        more.className = 'hokensync-diff-more'
        more.textContent = t('…и ещё {n} {unit} в этом месте', { n: total - shown, unit: pluralLines(total - shown) })
        item.appendChild(more)
    }

    return item
}

// Раскрывающийся список отличий от первой версии.
function createDiffBox(cardNumber: number, data: Analysis, reference: Analysis, diff: DiffResult): HTMLElement {
    const box = document.createElement('div')

    box.className = 'hokensync-version-diffbox'
    box.hidden = true

    if (diff.similar < 0.3) {
        const note = document.createElement('div')

        note.className = 'hokensync-diff-note'
        note.textContent =
            t('Тексты почти не совпадают: общих строк {common} из {total}. ', { common: diff.common, total: Math.max(reference.lines.length, data.lines.length) }) +
            t('Скорее всего это другой текст, перевод или другая запись.')
        box.appendChild(note)

        return box
    }

    const legend = document.createElement('div')

    legend.className = 'hokensync-diff-note'
    legend.textContent =
        t('− строка из №1, + строка из №{n}. Изменённые слова выделены. Регистр и знаки препинания не сравниваются.', { n: cardNumber })
    box.appendChild(legend)

    for (const hunk of diff.hunks.slice(0, MAX_HUNKS)) {
        box.appendChild(createHunk(hunk, cardNumber, data))
    }

    if (diff.hunks.length > MAX_HUNKS) {
        const more = document.createElement('div')

        more.className = 'hokensync-diff-more'
        more.textContent = t('Показаны первые {shown} мест из {total}.', { shown: MAX_HUNKS, total: diff.hunks.length })
        box.appendChild(more)
    }

    return box
}

export function renderVersionsScreen(options: VersionsScreenOptions): void {
    if (!uiState.content) return

    uiState.currentMode = 'text'
    setContent()

    const { track, cards } = options
    const analyses = cards.map(analyze)
    const reference = { card: cards[0], data: analyses[0] }

    const wrapper = document.createElement('div')
    wrapper.id = 'hokensync-library'

    const header = document.createElement('div')
    header.id = 'hokensync-library-header'

    const headerIcon = document.createElement('div')
    headerIcon.className = 'hokensync-library-header-icon'
    headerIcon.textContent = '♫'

    const headerText = document.createElement('div')
    headerText.className = 'hokensync-library-header-text'

    const title = document.createElement('div')
    title.className = 'hokensync-library-title'
    title.textContent = t('Выбор версии текста')

    const description = document.createElement('div')
    description.className = 'hokensync-library-description'
    description.textContent =
        options.mode === 'found'
            ? t('Выбери версию, которую плеер будет использовать как найденный текст. Смотри, с какой строки он начинается.')
            : t('Версии отличаются таймкодами, проигрышами, названием и словами в скобках. Сравни и выбери.')

    headerText.appendChild(title)
    headerText.appendChild(description)

    const count = document.createElement('div')
    count.className = 'hokensync-library-count'
    count.textContent = t(cards.length < 5 ? t('{n} версии') : t('{n} версий'), { n: cards.length })

    header.appendChild(headerIcon)
    header.appendChild(headerText)
    header.appendChild(count)

    const list = document.createElement('div')
    list.id = 'hokensync-saved-lyrics-list'
    // Колесо не должно уходить наружу, иначе список не прокручивается (так же сделано в списке строк ресинка).
    list.addEventListener('wheel', (event) => event.stopPropagation(), { passive: true })

    cards.forEach((card, index) => {
        const data = analyses[index]
        const diff = index > 0 ? buildHunks(reference.data, data) : null

        const item = document.createElement('div')
        item.className = card.current ? 'hokensync-version current' : 'hokensync-version'

        const head = document.createElement('div')
        head.className = 'hokensync-version-head'

        const number = document.createElement('span')
        number.className = 'hokensync-version-num'
        number.textContent = String(index + 1)

        const name = document.createElement('div')
        name.className = 'hokensync-version-name'
        name.textContent = `${card.artistName || track.artist} — ${card.trackName || track.title}`

        head.appendChild(number)
        head.appendChild(name)
        head.appendChild(createFormatBadge(card))

        if (card.current) {
            const tag = document.createElement('span')

            tag.className = 'hokensync-version-tag'
            tag.textContent = t('Сейчас подставлено')
            head.appendChild(tag)
        }

        const origin = document.createElement('div')
        origin.className = 'hokensync-version-origin'
        origin.textContent = t('Источник: {origin}', { origin: card.origin }) + (card.copies ? t(' · объединено одинаковых: {n}', { n: card.copies }) : '')

        const chips = document.createElement('div')
        chips.className = 'hokensync-version-chips'

        chips.appendChild(createChip(card.synced ? t('С таймкодами') : t('Только текст'), card.synced ? 'ok' : 'warn'))

        if (card.duration !== undefined) {
            if (track.duration !== undefined) {
                const gap = card.duration - track.duration
                const close = Math.abs(gap) < 1.5
                const note = close ? t('как у трека') : `${gap > 0 ? '+' : '−'}${Math.round(Math.abs(gap))} ${t('с')}`

                chips.appendChild(createChip(`${clock(card.duration)} (${note})`, close ? 'ok' : Math.abs(gap) <= 5 ? '' : 'warn'))
            } else {
                chips.appendChild(createChip(clock(card.duration)))
            }
        } else {
            chips.appendChild(createChip(t('Длительность неизвестна'), 'warn'))
        }

        // Пометка к названию («Live At …») у Яндекса хранится отдельно, а в LRCLIB часто вписана в название: сравниваем и с ней, и без.
        const version = track.version?.replace(/^[\s(\[]+|[\s)\]]+$/g, '').trim() ?? ''
        const cardName = normalizeText(card.trackName)
        const sameTitle = cardName === normalizeText(track.title) || (Boolean(track.baseTitle) && cardName === normalizeText(track.baseTitle!))
        const hasVersion = version === '' || cardName.includes(normalizeText(version))
        const sameArtist = normalizeText(card.artistName) === normalizeText(track.artist)

        if (sameTitle && sameArtist) {
            chips.appendChild(createChip(t('Название и исполнитель совпадают'), 'ok'))
        } else {
            if (!sameTitle) chips.appendChild(createChip(t('Название: «{name}»', { name: card.trackName }), 'warn'))
            if (!sameArtist) chips.appendChild(createChip(t('Исполнитель: «{name}»', { name: card.artistName }), 'warn'))
        }

        // У песни есть пометка («Live At …»), а запись называется без неё: это может быть другая версия (например оригинал).
        if (!hasVersion) chips.appendChild(createChip(t('У записи нет пометки «{version}»', { version }), 'warn'))

        if (card.synced && data.firstTime !== null && data.lastTime !== null) {
            chips.appendChild(createChip(t('Текст: {from} – {to}', { from: clock(data.firstTime), to: clock(data.lastTime) })))
            chips.appendChild(createChip(data.breaks ? t('Проигрышей: {n}', { n: data.breaks }) : t('Без проигрышей')))
        }

        chips.appendChild(createChip(t('Строк: {n}', { n: data.lines.length })))
        chips.appendChild(createChip(data.brackets ? t('В скобках: {n} стр.', { n: data.brackets }) : t('Без скобок'), data.brackets ? 'warn' : ''))

        item.appendChild(head)
        item.appendChild(origin)

        if (card.alsoNamed?.length) {
            const named = document.createElement('div')
            const shown = card.alsoNamed.slice(0, 3).join('; ')
            const rest = card.alsoNamed.length - 3

            named.className = 'hokensync-version-origin'
            named.textContent = t('Тот же текст с теми же таймкодами у записей: {names}', { names: `${shown}${rest > 0 ? t(' и ещё {n}', { n: rest }) : ''}` })
            item.appendChild(named)
        }
        item.appendChild(chips)
        item.appendChild(createPreview(data.lines))

        if (data.samples.length) {
            const samples = document.createElement('div')

            samples.className = 'hokensync-version-diff'
            samples.textContent = t('В скобках, например: {samples}', { samples: data.samples.join(', ') })
            item.appendChild(samples)
        }

        if (diff) {
            const summary = document.createElement('div')

            summary.className = 'hokensync-version-diff'
            summary.textContent = describeDifference(card, data, reference, diff)
            item.appendChild(summary)

            // Подробности: какие строки и где отличаются.
            if (diff.similar < 0.3 || diff.hunks.length) {
                const openLabel =
                    diff.similar < 0.3
                        ? t('Показать, почему тексты разные')
                        : t('Показать, что отличается ({n} {unit})', { n: diff.hunks.length, unit: pluralPlaces(diff.hunks.length) })
                const box = createDiffBox(index + 1, data, reference.data, diff)
                const toggle = document.createElement('button')

                toggle.type = 'button'
                toggle.className = 'hokensync-version-toggle'
                toggle.textContent = openLabel
                toggle.addEventListener('click', () => {
                    box.hidden = !box.hidden
                    toggle.textContent = box.hidden ? openLabel : t('Скрыть отличия')
                })

                item.appendChild(toggle)
                item.appendChild(box)
            }
        }

        const actions = document.createElement('div')
        actions.className = 'hokensync-version-actions'

        const foundMode = options.mode === 'found'

        // Выбрать версию как найденную: её подставляет плеер, делать текст своим не нужно.
        if (card.synced && !card.current) {
            actions.appendChild(
                createButton(t('Использовать как найденный'), () => options.onUseAsFound(card), foundMode ? 'primary' : ''),
            )
        }

        if (!foundMode && (card.plain.trim() || card.synced)) {
            actions.appendChild(
                createButton(options.hasText ? t('Заменить текст в поле') : t('Вставить текст в поле'), () => options.onInsert(card.plain)),
            )
        }

        if (!foundMode && card.synced) {
            actions.appendChild(
                createButton(t('Загрузить с таймкодами'), () => options.onImportSynced(card.synced), 'hokensync-edit-text-btn'),
            )
        }

        if (card.synced || card.plain.trim()) actions.appendChild(createDownloadButton(card, track))

        item.appendChild(actions)
        list.appendChild(item)
    })

    const footer = document.createElement('div')
    footer.id = 'hokensync-library-footer'
    footer.appendChild(createButton(t('Назад'), options.onBack))

    wrapper.appendChild(header)
    wrapper.appendChild(list)
    wrapper.appendChild(footer)

    uiState.content.appendChild(wrapper)
}