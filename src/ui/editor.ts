import type { WordLine } from '../lyricsfile'
import { getHokenSearchFailure, isHokenSearchRunning } from '../yandex/lyrics-model'
import { getLyricsSource } from '../lyrics-source'
import {
    clearTextDraft,
    deleteLyrics,
    deleteDraft,
    getSavedLyrics,
    isFoundDisabled,
    loadDraft,
    loadTextDraft,
    saveLyrics,
    saveDraft,
    saveTextDraft,
    setFoundDisabled,
} from '../storage'
import {
    SECTION_LABELS,
    countVerseLabels,
    formatLyricsText,
    lrcToDisplayText,
    lrcToPlainText,
    parseLrc,
    parseLyricsText,
    sectionsToText,
    serializeLrc,
    type LyricsLine,
    type SectionMark,
} from '../lyrics'
import {
    isPlaying,
    pause,
} from '../pulsesync'
import { createButton, setContent, setStatus, revealScrollbar, setIconLabel } from './common'
import { uiState } from './state'
import { showToast } from './toast'
import { attachSectionHighlight } from './text-highlight'
import { openChoiceMenu, type ChoiceItem } from './choice-menu'
import { findLyricsVariants, getCachedVariants } from '../lyrics-find'
import { mergeIdenticalVersions, renderVersionsScreen, type VersionCard } from './variants-screen'
import { startWordSync } from './word-sync-screen'
import { getCachedLyrics, hasLyricsNotFound, resetEditedLyrics, saveCachedLyrics } from '../lyrics-cache'
import { ICONS } from './icons'
import { t, tLabel } from '../i18n'
import { createEditorHead, takeSwitch } from './editor-tabs'
import { attachLyricsDrop, importLyricsFile, pickLyricsFile } from './lyrics-file-import'
import { showDeleteConfirm } from './confirm-dialog'
import { dwarn } from '../log'

// Совместимость: окно подтверждения теперь живёт в confirm-dialog.ts.
export { showDeleteConfirm, type DeleteConfirmOptions } from './confirm-dialog'

let foundSaveChain: Promise<void> = Promise.resolve()

// Пока правка найденного текста пишется в кэш, читать его рано: увидишь старый текст.
export function whenFoundSaved(): Promise<void> {
    return foundSaveChain
}

export type FoundCache = Awaited<ReturnType<typeof getCachedLyrics>>

// Читает найденный текст из кэша. Вызывается заранее, пока старый экран уходит, чтобы новый появился сразу целиком.
export function loadFoundCache(track: { title: string; artist: string }): Promise<FoundCache> {
    return whenFoundSaved()
        .then(() => getCachedLyrics(track.title, track.artist))
        .catch(() => null)
}

// Правки найденного текста пишутся в кэш найденных текстов, а не в собственные тексты.
function saveEditedFoundLyrics(track: { id?: string; title: string; artist: string; duration?: number; coverUrl?: string }): void {
    saveFoundLrc(track, serializeLrc(uiState.syncLines), copySections())
}

// То же по готовой записи LRC (общий редактор «Строки | Слова» правит найденный текст через неё).
export function saveFoundLrc(
    track: { id?: string; title: string; artist: string; duration?: number; coverUrl?: string },
    synced: string,
    sections: SectionMark[] | undefined,
    // Слова (из общего редактора): без этого аргумента остаются те, что были в кэше.
    wordMarks?: { words?: WordLine[]; skippedLines?: number[] },
): void {
    const plain = parseLrc(synced)
        .filter((line) => !line.isBreak)
        .map((line) => line.text)
        .join('\n')

    // По очереди, чтобы быстрые правки не перепутали порядок записи.
    foundSaveChain = foundSaveChain
        .then(() => getCachedLyrics(track.title, track.artist).catch(() => null))
        .then((cached) =>
            saveCachedLyrics({
                title: track.title,
                artist: track.artist,
                duration: cached?.duration ?? track.duration,
                plainLyrics: plain,
                syncedLyrics: synced,
                foundBy: cached?.foundBy,
                edited: true,
                words: wordMarks ? (wordMarks.words?.length ? wordMarks.words : undefined) : cached?.words,
                skippedLines: wordMarks ? (wordMarks.skippedLines?.length ? wordMarks.skippedLines : undefined) : cached?.skippedLines,
                sections,
                coverUrl: track.coverUrl ?? cached?.coverUrl,
                trackId: track.id ?? cached?.trackId,
                // Первоначальный вид запоминаем один раз, при первой правке: к нему можно вернуться.
                original:
                    cached?.original ??
                    (cached && !cached.edited
                        ? { plainLyrics: cached.plainLyrics, syncedLyrics: cached.syncedLyrics }
                        : undefined),
            }),
        )
        .catch((error) => {
            dwarn('[HokenSync] Не удалось сохранить правку найденного текста:', error)
            showToast('Правка не сохранилась', 'error', t('Не удалось записать найденный текст.'))
        })
}

// false — свой текст записать не удалось (уведомление об ошибке уже показано).
// Правка найденного текста пишется асинхронно, о её ошибке сообщает saveEditedFoundLyrics.
export function saveCurrentLyrics(): boolean {
    const track = uiState.currentTrack
    if (!track || !uiState.syncLines.length) return false

    if (uiState.editingFound) {
        saveEditedFoundLyrics(track)
        return true
    }

    const existing = getSavedLyrics(track.title, track.artist)

    const saved = saveLyrics({
        title: track.title,
        artist: track.artist,
        duration: track.duration,
        lrc: serializeLrc(uiState.syncLines),
        savedAt: Date.now(),
        coverUrl: track.coverUrl ?? existing?.coverUrl,
        album: track.albumName ?? existing?.album,
        sections: copySections(),
        trackId: track.id,
    })

    // Черновик удаляем, только когда текст действительно записан, иначе работа пропадёт.
    if (saved) deleteDraft(track.artist, track.title)

    return saved
}

// Расставлен ли хоть один таймкод. Пока нет, разметка не начата и черновик не нужен.
function hasPlacedMarks(lines: LyricsLine[]): boolean {
    return lines.some((line) => line.time !== null)
}

function copySections(): SectionMark[] | undefined {
    return uiState.sections.length ? uiState.sections.map((mark) => ({ ...mark })) : undefined
}

// false — черновик записать не удалось. Вне разметки и проверки сохранять нечего: это не ошибка.
export function saveCurrentDraft(): boolean {
    const track = uiState.currentTrack
    if (!track || !uiState.syncLines.length) return true

    // Ни одного таймкода ещё нет: разметку не начинали, черновик не делаем (и убираем пустой, если остался).
    if (uiState.currentMode === 'sync' && !hasPlacedMarks(uiState.syncLines)) {
        deleteDraft(track.artist, track.title)

        return true
    }

    if (
        uiState.currentMode === 'sync' ||
        uiState.currentMode === 'review' ||
        uiState.currentMode === 'review-break'
    ) {
        return saveDraft({
            title: track.title,
            artist: track.artist,
            duration: track.duration,
            lines: uiState.syncLines.map((line) => ({ ...line })),
            currentIndex: uiState.syncIndex,
            mode: uiState.currentMode,
            reviewIndex: uiState.reviewIndex,
            sections: copySections(),
        })
    }

    return true
}

export function renderTextEditor(): void {
    const content = uiState.content
    const currentTrack = uiState.currentTrack

    if (!content || !currentTrack) return

    // Правили найденный текст: «Назад к тексту» возвращает на его вкладку.
    if (uiState.editingFound) {
        renderFoundTextEditor()
        return
    }

    uiState.currentMode = 'text'
    setContent()

    const saved = getSavedLyrics(currentTrack.title, currentTrack.artist)
    if (saved && !saved.coverUrl && currentTrack.coverUrl) {
        saveLyrics({
            ...saved,
            coverUrl: currentTrack.coverUrl,
        })
    }
    let draft = loadDraft(currentTrack.artist, currentTrack.title)

    let draftIsResync =
        draft?.mode === 'resync' ||
        draft?.mode === 'resync-review' ||
        draft?.mode === 'resync-break'

    if (
        saved &&
        draft &&
        (draft.mode === 'sync' || draft.mode === 'review' || draft.mode === 'review-break')
    ) {
        deleteDraft(currentTrack.artist, currentTrack.title)
        draft = null
    }

    if (saved && draftIsResync) {
        deleteDraft(currentTrack.artist, currentTrack.title)
        draft = null
        draftIsResync = false
    }

    // Пустой черновик (разметку начали, но ни одного таймкода не поставили; остался от прежних версий): не показываем, текст не теряем.
    if (draft && (draft.mode === undefined || draft.mode === 'sync') && !hasPlacedMarks(draft.lines)) {
        if (!saved && !loadTextDraft(currentTrack.artist, currentTrack.title).trim()) {
            saveTextDraft(
                currentTrack.artist,
                currentTrack.title,
                sectionsToText(
                    draft.lines.filter((line) => !line.isBreak).map((line) => line.text),
                    draft.sections ?? [],
                ),
            )
        }

        deleteDraft(currentTrack.artist, currentTrack.title)
        draft = null
    }

    const draftMode =
        draft?.mode ??
        (draft && draft.currentIndex >= draft.lines.length ? 'review' : 'sync')

    let statusText = t('Вставь обычный текст песни — по одной строке на каждую строку вокала.')

    if (saved && draft) {
        statusText = t('Старый текст сохранён. Есть незавершённая версия, которую можно продолжить.')
    } else if (saved) {
        const existingSource = getLyricsSource(currentTrack)
        statusText =
            existingSource === 'native'
                ? t('Для этой песни уже сохранён собственный текст. Песня также имеет текст от Яндекс.')
                : existingSource === 'lrclib'
                  ? t('Для этой песни уже сохранён собственный текст. Песня также имеет текст от PulseSync.')
                  : t('Для этой песни уже сохранён собственный текст.')
    } else if (draft) {
        statusText = t('Найдена незавершённая работа. Её можно продолжить.')
    }

    const status = setStatus(statusText)
    let resume: HTMLButtonElement | null = null

    if (draft) {
        if (draftMode === 'review') {
            const index = Math.max(0, Math.min(draft.reviewIndex ?? 0, draft.lines.length - 1))
            resume = createButton(
                t('Продолжить проверку с {n}-й строки', { n: index + 1 }),
                () => {
                    uiState.syncLines = draft!.lines.map((line) => ({ ...line }))
                    uiState.sections = (draft!.sections ?? []).map((mark) => ({ ...mark }))
                    uiState.syncIndex = Math.min(draft!.currentIndex, uiState.syncLines.length)
                    uiState.reviewIndex = index
                    uiState.navigation.showReviewScreen(false, false)
                },
                'primary',
            )
        } else if (draftMode === 'review-break') {
            const index = Math.max(0, Math.min(draft.reviewIndex ?? 0, draft.lines.length - 1))
            resume = createButton(
                t('Продолжить установку проигрыша после {n}-й строки', { n: index + 1 }),
                () => {
                    uiState.syncLines = draft!.lines.map((line) => ({ ...line }))
                    uiState.sections = (draft!.sections ?? []).map((mark) => ({ ...mark }))
                    uiState.syncIndex = Math.min(draft!.currentIndex, uiState.syncLines.length)
                    uiState.reviewIndex = index
                    uiState.navigation.startBreakForLine(index, 'review')
                },
                'primary',
            )
        } else {
            resume = createButton(
                draft.currentIndex < draft.lines.length
                    ? t('Продолжить с {n}-й строки', { n: draft.currentIndex + 1 })
                    : t('Продолжить проверку таймкодов'),
                () => {
                    uiState.syncLines = draft!.lines.map((line) => ({ ...line }))
                    uiState.sections = (draft!.sections ?? []).map((mark) => ({ ...mark }))
                    uiState.syncIndex = Math.min(draft!.currentIndex, uiState.syncLines.length)

                    if (draft!.currentIndex >= draft!.lines.length) {
                        if (isPlaying()) pause()
                        uiState.reviewIndex = Math.max(
                            0,
                            Math.min(draft!.reviewIndex ?? 0, uiState.syncLines.length - 1),
                        )
                        uiState.navigation.showReviewScreen(false, false)
                    } else {
                        uiState.navigation.showSyncScreen()
                    }
                },
                'primary',
            )
        }
    }

    if (resume) {
        const resumeBox = document.createElement('div')
        resumeBox.id = 'hokensync-resume'

        const resumeActions = document.createElement('div')
        resumeActions.className = 'hokensync-resume-actions'
        resume.style.margin = '0'

        const deleteDraftButton = createButton(
            t('Удалить черновик'),
            () => {
                // Текст из черновика возвращаем в поле ввода: удаляется только разметка таймкодов, сам текст остаётся.
                if (!saved) saveTextDraft(currentTrack!.artist, currentTrack!.title, draftText())

                deleteDraft(currentTrack!.artist, currentTrack!.title)
                showToast('Черновик удалён', 'delete', t('Незавершённая разметка стёрта.'))
                renderTextEditor()
            },
            'danger',
        )

        resumeActions.appendChild(resume)
        resumeActions.appendChild(deleteDraftButton)
        resumeBox.appendChild(resumeActions)
        content.appendChild(resumeBox)
    }

    const textarea = document.createElement('textarea')
    textarea.id = 'hokensync-textarea'
    textarea.placeholder = t('Первая строка\nВторая строка\nТретья строка\n...')

    // Сохранённый текст можно только читать. Чтобы переписать его, нужно удалить сохранённый.
    textarea.readOnly = Boolean(saved)

    let refreshHighlight: () => void = () => {}

    const draftText = (): string =>
        sectionsToText(
            draft!.lines.filter((line) => !line.isBreak).map((line) => line.text),
            draft!.sections ?? [],
        )

    textarea.value = draftIsResync
        ? draftText()
        : saved
          ? lrcToDisplayText(saved.lrc, saved.sections ?? [])
          : draft
            ? draftText()
            : loadTextDraft(currentTrack.artist, currentTrack.title)

    // Набранный текст не пропадает, если окно закрыли случайно (до перезапуска приложения).
    if (!saved) {
        textarea.addEventListener('input', () => {
            saveTextDraft(currentTrack.artist, currentTrack.title, textarea.value)
        })
    }

    let textareaScrollTarget = textarea.scrollTop
    let textareaScrollFrame = 0

    const animateTextareaScroll = (): void => {
        const current = textarea.scrollTop
        const distance = textareaScrollTarget - current

        if (Math.abs(distance) < 0.5) {
            textarea.scrollTop = textareaScrollTarget
            textareaScrollFrame = 0
            return
        }

        textarea.scrollTop = current + distance * 0.18
        textareaScrollFrame = window.requestAnimationFrame(animateTextareaScroll)
    }

    textarea.addEventListener('wheel', (event) => {
        event.preventDefault()
        event.stopPropagation()
        revealScrollbar(textarea)

        textareaScrollTarget = Math.max(
            0,
            Math.min(
                textarea.scrollHeight - textarea.clientHeight,
                textareaScrollTarget + event.deltaY,
            ),
        )

        if (!textareaScrollFrame) {
            textareaScrollFrame = window.requestAnimationFrame(animateTextareaScroll)
        }
    }, { capture: true, passive: false })

    const buttons = document.createElement('div')
    buttons.id = 'hokensync-buttons'

    // Один редактор: время строк и слова правятся на одном экране. Список строк (добавить, удалить, проигрыш, сдвинуть всё) — кнопка «Строки».
    // Тип текста (LRC или WORD) определяется сам: WORD, когда в тексте есть размеченные слова.
    if (saved) {
        buttons.appendChild(createButton(t('Редактор'), () => startWordSync(saved), 'primary'))
    }

    let startButton: HTMLButtonElement | null = null

    if (!saved) {
        startButton = createButton(
            t('Начать синхронизацию'),
            () => {
                // Форматирование применяется автоматически: без [тегов], знаков в конце строк и пустых строк.
                const { lines, sections } = parseLyricsText(textarea.value)

                if (!lines.length) {
                    showToast('Нет текста', 'error', t('Сначала вставь текст песни.'))
                    return
                }

                // Текст всегда создаётся как LRC: время начала каждой строки. WORD делается потом из готового LRC (разметка слов).
                // Набранный текст оставляем в черновике текста: если разметку бросят, не начав, он вернётся в поле.
                saveTextDraft(currentTrack.artist, currentTrack.title, textarea.value)
                uiState.navigation.startSynchronization(lines, sections)
            },
            'primary',
        )
    }

    // «Форматирование» и «Из файла» убраны в меню «⋯» внизу (см. moreButton), чтобы не занимать место.
    const formatText = (): void => {
        const before = textarea.value
        const formatted = formatLyricsText(before)

        if (!formatted) {
            showToast('Нет текста', 'error', t('Сначала вставь текст песни.'))
            return
        }

        if (formatted === before) {
            showToast('Текст уже в порядке', 'info', t('Менять нечего.'))
            return
        }

        textarea.value = formatted
        textarea.dispatchEvent(new Event('input'))
        showToast('Текст отформатирован', 'success', t('Лишние пробелы и знаки в конце строк убраны, метки на месте.'))
    }

    // «Из файла»: .lrc с таймкодами сохраняется сразу, .txt вставляется в поле. Файл можно и перетащить в поле.
    const onLyricsFile = (file: File): void => void importLyricsFile(file, textarea, importSyncedLines)

    // «Найти текст»: ищет текст песни в LRCLIB (сначала в том, что уже нашёл PulseSync), а мы его правим и размечаем.
    let findButton: HTMLButtonElement | null = null

    if (!saved) {
        findButton = createButton(t('Найти текст'), () => {
            if (!findButton || findButton.disabled) return

            const button = findButton
            const hasText = textarea.value.trim().length > 0

            button.disabled = true
            status.textContent = t('Ищу текст в LRCLIB…')

            // Все версии из LRCLIB и текст, который уже подставлен автоматически: чтобы их можно было сравнить.
            Promise.all([
                findLyricsVariants({
                    title: currentTrack.title,
                    artist: currentTrack.artist,
                    duration: currentTrack.duration,
                    baseTitle: currentTrack.baseTitle,
                    version: currentTrack.version,
                }),
                getCachedLyrics(currentTrack.title, currentTrack.artist).catch(() => null),
            ])
                .then(([variants, cached]) => {
                    status.textContent = statusText
                    button.disabled = false

                    const cachedSynced = cached?.syncedLyrics?.trim() ?? ''
                    const cachedPlain = cached?.plainLyrics?.trim() ?? ''

                    const cards: VersionCard[] = variants.map((variant) => ({
                        plain: variant.plain,
                        synced: variant.synced,
                        words: variant.words,
                        trackName: variant.trackName,
                        artistName: variant.artistName,
                        duration: variant.duration,
                        origin: 'LRCLIB',
                        confident: variant.confident,
                        current: Boolean(cachedSynced) && variant.synced === cachedSynced,
                    }))

                    // Подставленный автоматически текст, которого нет среди найденных (правки, текст PulseSync): ставим первым.
                    if ((cachedSynced || cachedPlain) && !cards.some((card) => card.current)) {
                        cards.unshift({
                            plain: cachedPlain || lrcToPlainText(cachedSynced),
                            synced: cachedSynced,
                            trackName: cached?.title ?? currentTrack.title,
                            artistName: cached?.artist ?? currentTrack.artist,
                            duration: cached?.duration,
                            origin: cached?.edited
                                ? t('найденный текст с твоими правками')
                                : t('найден автоматически ({source})', { source: cached?.foundBy === 'hokensync' ? 'HokenSync' : 'PulseSync' }),
                            confident: false,
                            current: true,
                        })
                    }

                    // Одинаковые во всём версии показываем один раз.
                    cards.splice(0, cards.length, ...mergeIdenticalVersions(cards))
                    cards.sort((a, b) => Number(b.current) - Number(a.current))

                    if (!cards.length) {
                        showToast('Текст не найден', 'warning', t('В LRCLIB этой песни нет. Вставь текст вручную.'))
                        return
                    }

                    // Несколько версий: показываем экран сравнения.
                    if (cards.length > 1) {
                        renderVersionsScreen({
                            track: currentTrack,
                            cards,
                            hasText,
                            onInsert: (plain) => {
                                saveTextDraft(currentTrack.artist, currentTrack.title, formatLyricsText(plain))
                                renderTextEditor()
                                showToast('Текст вставлен', 'success', t('Проверь его и поправь перед разметкой.'))
                            },
                            onImportSynced: (synced) => importSyncedLyrics(synced),
                            onUseAsFound: (card) => void useVersionAsFound(card, 'own'),
                            mode: 'own',
                            onBack: () => renderTextEditor(),
                        })
                        return
                    }

                    // Одна версия: меню, как раньше.
                    const found = cards[0]

                    const items: ChoiceItem[] = [
                        { label: (found.synced ? t('Найдено: {artist} — {track} (с таймкодами)', { artist: found.artistName, track: found.trackName }) : t('Найдено: {artist} — {track} (только текст)', { artist: found.artistName, track: found.trackName })), heading: true, onPick: () => {} },
                        {
                            label: hasText ? t('Заменить текст в поле') : t('Вставить текст в поле'),
                            onPick: () => {
                                textarea.value = formatLyricsText(found.plain)
                                textarea.dispatchEvent(new Event('input'))
                                showToast('Текст вставлен', 'success', t('Проверь его и поправь перед разметкой.'))
                            },
                        },
                    ]

                    if (found.synced) {
                        items.push({
                            label: t('Загрузить с готовыми таймкодами'),
                            onPick: () => importSyncedLyrics(found.synced),
                        })
                    }

                    openChoiceMenu(button, items)
                })
                .catch((error: unknown) => {
                    status.textContent = statusText
                    button.disabled = false
                    // 5xx: сервер LRCLIB сам не отвечает, к соединению это не относится.
                    const serverDown = error instanceof Error && /^LRCLIB 5\d\d$/.test(error.message)

                    showToast(
                        t('Поиск не удался'),
                        'error',
                        error instanceof Error && error.message === 'LRCLIB 429'
                            ? t('LRCLIB ограничил число запросов. Подожди пару минут и попробуй снова.')
                            : serverDown
                                ? t('Сервер LRCLIB сейчас недоступен. Попробуй позже.')
                                : t('Нет связи с LRCLIB. Проверь интернет или включи VPN и попробуй ещё раз.'),
                    )
                })
        }, 'hokensync-find-btn')
        setIconLabel(findButton, ICONS.search, t('Найти текст'))
    }

    let tagButton: HTMLButtonElement | null = null

    if (!saved) {
        tagButton = createButton(t('Метка'), () => {
            openChoiceMenu(
                tagButton!,
                [
                    { label: t('Вставить метку в место курсора'), onPick: () => {}, heading: true },
                    ...SECTION_LABELS.map((label) => ({
                        label,
                        onPick: () => insertSectionLabel(textarea, label, refreshHighlight, currentTrack),
                    })),
                ],
            )
        }, 'hokensync-tag-btn')
        setIconLabel(tagButton, ICONS.tag, t('Метка'))
    }

    const deleteButton = createButton(
        t('Удалить сохранённый'),
        () => {
            showDeleteConfirm(() => {
                deleteLyrics(currentTrack!.artist, currentTrack!.title)
                deleteDraft(currentTrack!.artist, currentTrack!.title)

                showToast(
                    t('Текст удалён'),
                    'delete',
                    t('Вернуть его можно в «Мои тексты» кнопкой «Удалённые». Если он ещё виден в плеере, смени трек или перезапусти приложение.'),
                )

                // Экран пересобирается без сохранённого текста: вместо «Изменить таймкоды» появится «Начать синхронизацию».
                renderTextEditor()
            }, {
                title: t('Удалить собственный текст?'),
                descriptionBefore: t('Собственный текст для песни '),
                highlightedText: `${currentTrack.artist || t('Неизвестный исполнитель')} — ${currentTrack.title || t('Без названия')}`,
                descriptionAfter: t(' будет удалён из HokenSync.'),
                icon: '🥺',
            })
        },
        'danger',
    )

    const closeButton = createButton(t('Назад'), () => void uiState.navigation.showLyricsMenu(), 'ml-auto')

    // Внутренности значка без обёртки <svg>: меню само рисует их в своей обёртке.
    const iconShapes = (icon: string): string => icon.replace(/^<svg[^>]*>/, '').replace(/<\/svg>$/, '')

    let moreButton: HTMLButtonElement | null = null

    if (!saved) {
        const moreItems: ChoiceItem[] = [
            { label: t('Форматирование'), icon: iconShapes(ICONS.format), onPick: formatText },
            { label: t('Из файла'), icon: iconShapes(ICONS.upload), onPick: () => pickLyricsFile(onLyricsFile) },
        ]

        moreButton = createButton('', () => openChoiceMenu(moreButton!, moreItems), 'hokensync-more-btn')
        moreButton.title = t('Ещё действия')
        moreButton.setAttribute('aria-label', t('Ещё действия'))
        moreButton.innerHTML =
            '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="5" cy="12" r="1.7"/><circle cx="12" cy="12" r="1.7"/><circle cx="19" cy="12" r="1.7"/></svg>'
    }

    if (startButton) buttons.appendChild(startButton)
    if (findButton) buttons.appendChild(findButton)
    if (tagButton) buttons.appendChild(tagButton)
    if (moreButton) buttons.appendChild(moreButton)
    if (saved) buttons.appendChild(deleteButton)
    buttons.appendChild(closeButton)

    const wrap = document.createElement('div')
    wrap.className = 'hokensync-textarea-wrap'

    const backdrop = document.createElement('div')
    backdrop.className = 'hokensync-textarea-backdrop'
    backdrop.setAttribute('aria-hidden', 'true')

    const copyButton = createButton('', () => copyLyricsText(textarea), 'hokensync-copy-btn')
    copyButton.innerHTML = ICONS.paperclip
    copyButton.setAttribute('aria-label', t('Копировать текст'))

    // Нечего копировать — кнопка неактивна (и подсказка у неё не показывается).
    const syncCopyState = (): void => {
        copyButton.disabled = !textarea.value.replace(/\u200B/g, '').trim()
    }

    textarea.addEventListener('input', syncCopyState)
    syncCopyState()

    wrap.appendChild(backdrop)
    wrap.appendChild(textarea)
    wrap.appendChild(copyButton)

    refreshHighlight = attachSectionHighlight(textarea, backdrop)

    if (!saved) attachLyricsDrop(wrap, onLyricsFile)

    // Статус слева, вкладки справа на одном уровне.
    const sw = takeSwitch()

    content.appendChild(createEditorHead(status, 'own', sw?.from, sw?.startedAt))
    content.appendChild(wrap)
    content.appendChild(buttons)

    if (sw) {
        wrap.classList.add(sw.slide)
        buttons.classList.add(sw.slide)
    }
}

// Вставляет строку-метку ([Куплет 2], [Припев]...) перед строкой, где стоит курсор. Куплеты нумеруются сами.
function insertSectionLabel(
    textarea: HTMLTextAreaElement,
    label: string,
    refresh: () => void,
    track: { artist: string; title: string },
): void {
    const value = textarea.value
    const caret = textarea.selectionStart ?? value.length
    const lineStart = value.lastIndexOf('\n', caret - 1) + 1
    const verseCount = countVerseLabels(value)
    const text = tLabel(label === 'Куплет' ? `Куплет ${verseCount + 1}` : label)

    const before = value.slice(0, lineStart)
    const needsBlank = before.length > 0 && !before.endsWith('\n\n')
    const insert = `${needsBlank ? '\n' : ''}[${text}]\n`

    textarea.value = before + insert + value.slice(lineStart)

    const position = before.length + insert.length

    textarea.focus()
    textarea.setSelectionRange(position, position)
    // Событие input обновляет подсветку, сохранение набранного текста и состояние кнопки копирования.
    textarea.dispatchEvent(new Event('input'))
}

// Готовая синхронизация из LRCLIB сохраняется сразу, как после обычной разметки.
// Поправить таймкоды потом можно в «Изменить таймкоды отдельных строк».
// Вкладка «Найденный текст»: то, что подставил PulseSync или HokenSync.
// Правки идут в сам найденный текст, свой текст не затрагивается.
// prefetched — кэш, который начали читать заранее при переключении вкладки.
export function renderFoundTextEditor(prefetched?: Promise<FoundCache>): void {
    const content = uiState.content
    const track = uiState.currentTrack

    if (!content || !track) return

    uiState.currentMode = 'text'
    setContent()

    const sw = takeSwitch()
    const status = setStatus('')
    const head = createEditorHead(status, 'found', sw?.from, sw?.startedAt)

    content.appendChild(head)

    void (prefetched ?? loadFoundCache(track))
        .then((cached) => {
            // Пока читали кэш, экран могли сменить: тогда ничего не рисуем.
            if (!head.isConnected) return

            const synced = cached?.syncedLyrics?.trim() ?? ''
            const plain = cached?.plainLyrics?.trim() ?? ''
            const hasText = Boolean(synced || plain)
            const saved = getSavedLyrics(track.title, track.artist)
            const source = cached?.foundBy === 'hokensync' ? 'HokenSync' : 'PulseSync'

            let statusText = t('Автоматически найденного текста пока нет. PulseSync или HokenSync подставят его сами, когда найдут.')

            if (hasText) {
                statusText = synced
                    ? t('Текст добавлен автоматически ({source}), с таймкодами.', { source })
                    : t('Текст добавлен автоматически ({source}), только текст, без таймкодов.', { source })

                if (cached?.edited) statusText += t(' Ты его менял.')
                if (saved) statusText += t(' У песни есть свой текст, он показывается вместо найденного.')
            }

            status.textContent = statusText

            // Найденный текст отключён вручную («Оставить без текста»): здесь только пояснение и кнопка включения.
            if (isFoundDisabled(track.artist, track.title)) {
                const offWrap = document.createElement('div')
                const offBackdrop = document.createElement('div')
                const offNote = document.createElement('div')
                const offTitle = document.createElement('div')
                const offText = document.createElement('div')
                const offButtons = document.createElement('div')

                status.textContent = t('Найденный текст отключён вручную.')

                offWrap.className = sw ? `hokensync-textarea-wrap ${sw.slide}` : 'hokensync-textarea-wrap'
                offBackdrop.className = 'hokensync-textarea-backdrop'
                offBackdrop.setAttribute('aria-hidden', 'true')
                offNote.className = 'hokensync-converted-note'
                offTitle.className = 'hokensync-converted-title'
                offTitle.textContent = t('Найденный текст отключён вручную')
                offText.className = 'hokensync-converted-text'
                offText.textContent = t('Для этой песни HokenSync не ищет и не показывает найденный текст, как будто ничего не нашёл. Кнопка ниже включит его снова.')
                offNote.append(offTitle, offText)
                offWrap.append(offBackdrop, offNote)
                content.appendChild(offWrap)

                offButtons.id = 'hokensync-buttons'
                offButtons.appendChild(
                    createButton(
                        t('Включить найденный текст'),
                        () => {
                            setFoundDisabled(track.artist, track.title, false)
                            showToast('Найденный текст включён', 'success', t('HokenSync снова ищет текст для этой песни.'))
                            renderFoundTextEditor()
                        },
                        'hokensync-edit-text-btn',
                    ),
                )
                offButtons.appendChild(createButton(t('Назад'), () => void uiState.navigation.showLyricsMenu(), 'ml-auto'))

                if (sw) offButtons.classList.add(sw.slide)

                content.appendChild(offButtons)
                return
            }

            // Найденный текст переделан в свой: сам текст здесь не показываем, только пояснение и кнопка возврата.
            if (hasText && saved?.fromFound) {
                const restoreFound = async (): Promise<void> => {
                    // Берём свой текст таким, какой он сейчас (с правками после переделки).
                    const current = getSavedLyrics(track.title, track.artist)

                    if (!current) {
                        renderFoundTextEditor()
                        return
                    }

                    try {
                        const changed = Boolean(cached?.edited) || current.lrc.trim() !== synced

                        await saveCachedLyrics({
                            title: track.title,
                            artist: track.artist,
                            duration: cached?.duration ?? track.duration,
                            plainLyrics: changed ? lrcToPlainText(current.lrc) : plain,
                            syncedLyrics: current.lrc,
                            foundBy: cached?.foundBy,
                            words: cached?.words,
                            edited: changed,
                            sections: current.sections,
                            coverUrl: current.coverUrl ?? cached?.coverUrl,
                            trackId: track.id ?? cached?.trackId ?? current.trackId,
                            original:
                                cached?.original ??
                                (cached && !cached.edited
                                    ? { plainLyrics: cached.plainLyrics, syncedLyrics: cached.syncedLyrics }
                                    : undefined),
                        })

                        // Текст уже лежит среди найденных, свой больше не нужен.
                        deleteLyrics(current.artist, current.title, false)
                        showToast('Текст снова найденный', 'success', t('Свой текст убран, текст вернулся на вкладку «Найденный текст».'))
                        renderFoundTextEditor()
                    } catch (error) {
                        dwarn('[HokenSync] Не удалось вернуть текст в найденные:', error)
                        showToast('Не удалось вернуть', 'error', t('Свой текст остался как есть.'))
                    }
                }

                const convertedWrap = document.createElement('div')
                const convertedBackdrop = document.createElement('div')
                const note = document.createElement('div')
                const noteTitle = document.createElement('div')
                const noteText = document.createElement('div')

                status.textContent = t('Найденный текст переделан в свой.')

                convertedWrap.className = sw ? `hokensync-textarea-wrap ${sw.slide}` : 'hokensync-textarea-wrap'
                convertedBackdrop.className = 'hokensync-textarea-backdrop'
                convertedBackdrop.setAttribute('aria-hidden', 'true')
                note.className = 'hokensync-converted-note'
                noteTitle.className = 'hokensync-converted-title'
                noteTitle.textContent = t('Найденный текст переделан в свой')
                noteText.className = 'hokensync-converted-text'
                noteText.textContent =
                    t('Он теперь на вкладке «Свой текст», здесь его не показываем. Кнопка ниже вернёт его сюда как найденный.')

                note.appendChild(noteTitle)
                note.appendChild(noteText)
                convertedWrap.appendChild(convertedBackdrop)
                convertedWrap.appendChild(note)
                content.appendChild(convertedWrap)

                const convertedButtons = document.createElement('div')

                convertedButtons.id = 'hokensync-buttons'
                convertedButtons.appendChild(
                    createButton(t('Вернуть как найденный'), () => void restoreFound(), 'hokensync-edit-text-btn'),
                )
                convertedButtons.appendChild(createButton(t('Назад'), () => void uiState.navigation.showLyricsMenu(), 'ml-auto'))

                if (sw) convertedButtons.classList.add(sw.slide)

                content.appendChild(convertedButtons)
                return
            }

            if (hasText) {
                const wrap = document.createElement('div')

                wrap.className = sw ? `hokensync-textarea-wrap ${sw.slide}` : 'hokensync-textarea-wrap'

                const backdrop = document.createElement('div')

                backdrop.className = 'hokensync-textarea-backdrop'
                backdrop.setAttribute('aria-hidden', 'true')

                const textarea = document.createElement('textarea')

                textarea.id = 'hokensync-textarea'
                textarea.readOnly = true
                textarea.value = synced ? lrcToDisplayText(synced, cached?.sections ?? []) : plain

                const copyButton = createButton('', () => copyLyricsText(textarea), 'hokensync-copy-btn')

                copyButton.innerHTML = ICONS.paperclip
                copyButton.setAttribute('aria-label', t('Копировать текст'))

                wrap.appendChild(backdrop)
                wrap.appendChild(textarea)
                wrap.appendChild(copyButton)

                // Текст рисуется в подложке (сам textarea прозрачный), как в обычном редакторе.
                attachSectionHighlight(textarea, backdrop)

                content.appendChild(wrap)
            } else {
                // Текста нет: рисуем пустое поле, чтобы столбикам было к чему прирасти.
                const emptyWrap = document.createElement('div')
                const emptyBackdrop = document.createElement('div')

                emptyWrap.className = sw ? `hokensync-textarea-wrap ${sw.slide}` : 'hokensync-textarea-wrap'
                emptyBackdrop.className = 'hokensync-textarea-backdrop'
                emptyBackdrop.setAttribute('aria-hidden', 'true')
                emptyWrap.appendChild(emptyBackdrop)

                // Вместо пустого поля — пояснение на всё поле: почему найденного текста нет.
                const emptyNote = document.createElement('div')
                const emptyTitle = document.createElement('div')
                const emptyText = document.createElement('div')

                emptyNote.className = 'hokensync-converted-note'
                emptyTitle.className = 'hokensync-converted-title'
                emptyTitle.textContent = t('Найденного текста нет')
                emptyText.className = 'hokensync-converted-text'
                emptyText.textContent = t('PulseSync и HokenSync ещё не подставили текст. Если найдут, он появится здесь сам.')
                emptyNote.appendChild(emptyTitle)
                emptyNote.appendChild(emptyText)
                emptyWrap.appendChild(emptyNote)
                content.appendChild(emptyWrap)

                const fillEmptyReason = async (): Promise<void> => {
                    const failure = getHokenSearchFailure(track.title, track.artist)
                    let reasonTitle = t('Найденного текста нет')
                    let reasonText = ''

                    if (getLyricsSource(track) === 'native') {
                        reasonText = t('У песни есть текст Яндекс Музыки с таймкодами: он показывается сам, искать текст в интернете не нужно.')
                    } else if (isHokenSearchRunning(track.title, track.artist)) {
                        reasonTitle = t('Ищу текст…')
                        reasonText = t('HokenSync ищет текст в LRCLIB. Как только найдёт, он появится здесь.')
                    } else if (failure === 'network') {
                        reasonText = t('Нет связи с LRCLIB, поэтому текст не нашёлся. Включи VPN или прокси и открой вкладку снова.')
                    } else if (failure === 'limit') {
                        reasonText = t('LRCLIB временно ограничил запросы. HokenSync повторит поиск чуть позже.')
                    } else if (failure === 'server') {
                        reasonText = t('Сервер LRCLIB сейчас недоступен. HokenSync повторит поиск позже.')
                    } else if (getCachedVariants(track)?.length) {
                        reasonText = t('В LRCLIB есть варианты текста, но HokenSync не уверен, что они подходят, и не подставил их сам. Выбрать вариант: «Ещё действия» → «Выбрать другую версию».')
                    } else if (await hasLyricsNotFound(track.title, track.artist).catch(() => false)) {
                        reasonText = t('Ни PulseSync, ни LRCLIB не нашли текст этой песни. Можно поискать другую версию через «Ещё действия» или добавить свой текст.')
                    } else {
                        return
                    }

                    if (!emptyNote.isConnected) return

                    emptyTitle.textContent = reasonTitle
                    emptyText.textContent = reasonText
                }

                void fillEmptyReason()
            }

            const buttons = document.createElement('div')

            buttons.id = 'hokensync-buttons'

            if (synced) {
                buttons.appendChild(
                    createButton(
                        t('Изменить таймкоды отдельных строк'),
                        () => {
                            // Дальше работает обычный редактор, но сохраняет он в найденный текст.
                            uiState.editingFound = true
                            startWordSync(
                                {
                                    title: track.title,
                                    artist: track.artist,
                                    duration: track.duration,
                                    lrc: synced,
                                    savedAt: cached?.savedAt ?? Date.now(),
                                    sections: cached?.sections,
                                    words: cached?.words,
                                    skippedLines: cached?.skippedLines,
                                },
                                undefined,
                                false,
                                (item) => saveFoundLrc(track, item.lrc, item.sections, { words: item.words, skippedLines: item.skippedLines }),
                            )
                        },
                        'primary',
                    ),
                )
            } else if (plain) {
                // Без таймкодов править в найденном тексте нечего: его можно только разметить как свой.
                buttons.appendChild(
                    createButton(
                        t('Разметить таймкоды'),
                        () => {
                            // Набранный на вкладке «Свой текст» текст не затираем.
                            if (loadTextDraft(track.artist, track.title).trim()) {
                                showToast('Поле «Свой текст» не пустое', 'warning', t('Очисти его, чтобы вставить найденный текст.'))
                                return
                            }

                            saveTextDraft(track.artist, track.title, formatLyricsText(plain))
                            renderTextEditor()
                        },
                        'primary',
                    ),
                )
            }

            // Дополнительные действия собраны в одно меню, чтобы не занимать место внизу.
            const openVersions = (): void => {
                status.textContent = t('Ищу версии в LRCLIB…')

                void collectVersionCards(track)
                    .then((cards) => {
                        if (!cards.length) {
                            showToast('Версий нет', 'warning', t('В LRCLIB этой песни нет.'))
                            return
                        }

                        renderVersionsScreen({
                            track,
                            cards,
                            hasText: false,
                            mode: 'found',
                            onInsert: () => undefined,
                            onImportSynced: () => undefined,
                            onUseAsFound: (card) => void useVersionAsFound(card, 'found'),
                            onBack: () => renderFoundTextEditor(),
                        })
                    })
                    .catch((error) => {
                        dwarn('[HokenSync] Не удалось загрузить версии текста:', error)
                        showToast('Версии не загрузились', 'error', t('LRCLIB сейчас недоступен. Попробуй позже.'))
                    })
                    .finally(() => {
                        status.textContent = statusText
                    })
            }

            // Найденный текст с таймкодами можно сделать своим: он сохранится как «Свой текст» вместе с метками.
            const convertToOwn = (): void => {
                const converted = saveLyrics({
                    title: track.title,
                    artist: track.artist,
                    duration: track.duration,
                    lrc: synced,
                    savedAt: Date.now(),
                    coverUrl: track.coverUrl ?? cached?.coverUrl,
                    album: track.albumName,
                    sections: cached?.sections,
                    fromFound: true,
                    trackId: track.id,
                    words: cached?.words,
                    skippedLines: cached?.skippedLines,
                })

                // Не записалось: уведомление об ошибке уже показано, остаёмся на месте.
                if (!converted) return

                uiState.editingFound = false
                showToast(
                    t('Текст стал своим'),
                    'success',
                    t('Теперь его можно править на вкладке «Свой текст». Вернуть его в найденные можно на вкладке «Найденный текст».'),
                )
                renderTextEditor()
            }

            const askConvert = (): void => {
                // Свой текст уже есть: заменять его без вопроса нельзя.
                if (getSavedLyrics(track.title, track.artist)) {
                    showDeleteConfirm(convertToOwn, {
                        title: t('Заменить свой текст?'),
                        descriptionBefore: t('У песни уже есть свой текст. Он будет '),
                        highlightedText: t('заменён найденным'),
                        descriptionAfter: t('. Отменить это будет нельзя.'),
                        icon: '↔',
                        confirmLabel: t('Заменить'),
                    })
                    return
                }

                convertToOwn()
            }

            // Правленый найденный текст можно вернуть к первоначальному виду.
            const askReset = (): void => {
                showDeleteConfirm(
                    async () => {
                        try {
                            // Ждём, пока допишутся прежние правки, иначе они затрут сброс.
                            await foundSaveChain

                            const result = await resetEditedLyrics(track.title, track.artist)


                            if (result === 'removed') {
                                showToast('Правки сброшены', 'info', t('Первоначальный вид не сохранился: текст удалён и найдётся заново.'))
                            } else {
                                showToast('Правки сброшены', 'success', t('Текст вернулся к первоначальному виду.'))
                            }

                            const current = uiState.currentTrack

                            if (current && current.title === track.title && current.artist === track.artist) {
                                renderFoundTextEditor()
                            }
                        } catch (error) {
                            dwarn('[HokenSync] Не удалось сбросить правки найденного текста:', error)
                            showToast('Не удалось сбросить', 'error', t('Правки остались как есть.'))
                        }
                    },
                    {
                        title: t('Сбросить правки?'),
                        descriptionBefore: t('Таймкоды, строки и метки, которые ты менял, вернутся к '),
                        highlightedText: t('первоначальному виду'),
                        descriptionAfter: t('. Отменить это будет нельзя.'),
                        icon: '↩',
                        confirmLabel: t('Сбросить'),
                    },
                )
            }

            // Значки пунктов: две версии текста, лист с пером, стрелка отмены.
            const iconVersions =
                '<path class="hs-mi-back" d="M9 7V5.7a2.2 2.2 0 0 1 2.2-2.2h6.6A2.2 2.2 0 0 1 20 5.7v8.6a2.2 2.2 0 0 1-2.2 2.2H15"/>' +
                '<rect class="hs-mi-front" x="4" y="7" width="11" height="14" rx="2.2"/>'

            const iconConvert =
                '<path d="M11.5 20.5H5.5v-17h8L17 7v3.5"/><path d="M13.5 3.5V7H17"/>' +
                '<path class="hs-mi-line" d="M8.5 11h5M8.5 14.5h3"/>' +
                '<g class="hs-mi-pen"><path d="m13.2 20.3.7-2.7 5.6-5.6a1.4 1.4 0 0 1 2 2l-5.6 5.6z"/><path d="m17.8 13.8 2 2"/></g>'

            const iconReset =
                '<g class="hs-mi-undo"><path d="M4 12a8 8 0 1 0 2.5-5.8"/><path d="M4 4.2v4.6h4.6"/></g>'

            const iconOff = '<circle cx="12" cy="12" r="8.2"/><path d="M6.2 17.8 17.8 6.2"/>'

            // Найденный текст убирается совсем: будто HokenSync его не нашёл. Вернуть можно кнопкой на этом же экране.
            const disableFound = (): void => {
                setFoundDisabled(track.artist, track.title, true)
                showToast('Песня без найденного текста', 'delete', t('Текст убран из вариантов. Вернуть его можно кнопкой «Включить найденный текст».'))
                renderFoundTextEditor()
            }

            const moreItems: ChoiceItem[] = [{ label: t('Выбрать другую версию'), icon: iconVersions, onPick: openVersions }]

            if (synced) moreItems.push({ label: t('Превратить в свой текст'), icon: iconConvert, onPick: askConvert })

            if (cached?.edited) {
                moreItems.push({ label: t('Сбросить правки'), icon: iconReset, danger: true, separator: true, onPick: askReset })
            }

            // «Оставить без текста» — отдельным пунктом внизу, под чертой: действие необычное, и случайно задеть его не должно быть легко.
            moreItems.push({ label: t('Оставить без текста'), icon: iconOff, separator: true, onPick: disableFound })

            const moreButton = createButton('', () => openChoiceMenu(moreButton, moreItems), 'hokensync-more-btn')

            moreButton.title = t('Ещё действия')
            moreButton.setAttribute('aria-label', t('Ещё действия'))
            moreButton.innerHTML =
                '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="5" cy="12" r="1.7"/><circle cx="12" cy="12" r="1.7"/><circle cx="19" cy="12" r="1.7"/></svg>'

            buttons.appendChild(moreButton)

            buttons.appendChild(createButton(t('Назад'), () => void uiState.navigation.showLyricsMenu(), 'ml-auto'))

            if (sw) buttons.classList.add(sw.slide)

            content.appendChild(buttons)

        })
}

// Все версии текста: из LRCLIB и уже подставленная автоматически. Одинаковые по содержимому объединены, текущая идёт первой.
async function collectVersionCards(track: { title: string; baseTitle?: string; artist: string; duration?: number; version?: string }): Promise<VersionCard[]> {
    const [variants, cached] = await Promise.all([
        findLyricsVariants({ title: track.title, baseTitle: track.baseTitle, artist: track.artist, duration: track.duration, version: track.version }),
        getCachedLyrics(track.title, track.artist).catch(() => null),
    ])

    const cachedSynced = cached?.syncedLyrics?.trim() ?? ''
    const cachedPlain = cached?.plainLyrics?.trim() ?? ''

    const cards: VersionCard[] = variants.map((variant) => ({
        plain: variant.plain,
        synced: variant.synced,
        words: variant.words,
        trackName: variant.trackName,
        artistName: variant.artistName,
        duration: variant.duration,
        origin: 'LRCLIB',
        confident: variant.confident,
        current: Boolean(cachedSynced) && variant.synced === cachedSynced,
    }))

    // Подставленный автоматически текст, которого нет среди найденных (правки, текст PulseSync).
    if ((cachedSynced || cachedPlain) && !cards.some((card) => card.current)) {
        cards.unshift({
            plain: cachedPlain || lrcToPlainText(cachedSynced),
            synced: cachedSynced,
            trackName: cached?.title ?? track.title,
            artistName: cached?.artist ?? track.artist,
            // Прежние записи хранили длительность трека, а не текста: совпадающую с длительностью трека считаем неизвестной.
            duration: cached?.duration !== undefined && cached.duration !== track.duration ? cached.duration : undefined,
            origin: cached?.edited
                ? t('найденный текст с твоими правками или выбором')
                : t('найден автоматически ({source})', { source: cached?.foundBy === 'hokensync' ? 'HokenSync' : 'PulseSync' }),
            confident: false,
            current: true,
        })
    }

    cards.splice(0, cards.length, ...mergeIdenticalVersions(cards))
    cards.sort((a, b) => Number(b.current) - Number(a.current))

    return cards
}

// Выбранная версия записывается как найденный текст: её подставляет плеер. PulseSync её не перезапишет.
async function useVersionAsFound(card: VersionCard, from: 'own' | 'found'): Promise<void> {
    const track = uiState.currentTrack

    if (!track || !card.synced) return

    try {
        // Дописываем то, что ещё пишется в кэш.
        await whenFoundSaved()

        const cached = await getCachedLyrics(track.title, track.artist)

        await saveCachedLyrics({
            title: track.title,
            artist: track.artist,
            duration: card.duration,
            plainLyrics: card.plain.trim() || lrcToPlainText(card.synced),
            syncedLyrics: card.synced,
            foundBy: 'hokensync',
            // Выбор версии не правка: в «Мои тексты» такой текст не попадает, но автопоиск его уже не заменит.
            picked: true,
            words: card.words,
            coverUrl: track.coverUrl ?? cached?.coverUrl,
            trackId: track.id ?? cached?.trackId,
        })

        showToast('Версия выбрана', 'success', t('Теперь плеер использует эту версию как найденный текст.'))
    } catch (error) {
        dwarn('[HokenSync] Не удалось выбрать версию как найденную:', error)
        showToast('Не удалось выбрать версию', 'error', t('Найденный текст остался прежним.'))
        return
    }

    if (from === 'found') renderFoundTextEditor()
    else renderTextEditor()
}

function importSyncedLyrics(synced: string): void {
    importSyncedLines(parseLrc(synced).map((line) => ({ ...line })))
}

function importSyncedLines(lines: LyricsLine[], words?: WordLine[]): void {

    if (!lines.some((line) => !line.isBreak)) {
        showToast('Нет строк текста', 'error', t('В найденной синхронизации нечего загружать.'))
        return
    }

    uiState.syncLines = lines
    uiState.sections = []
    uiState.importedWords = words
    finishLyrics()
}

function copyLyricsText(textarea: HTMLTextAreaElement): void {
    const text = textarea.value.replace(/\u200B/g, '')

    if (!text.trim()) {
        showToast('Нечего копировать', 'warning', t('Поле с текстом пустое.'))
        return
    }

    const done = (): void => {
        showToast('Текст скопирован', 'success', t('В ваш буфер успешно скопирован текст песни с метками.'))
    }

    const fallback = (): void => {
        const copy = document.createElement('textarea')

        copy.value = text
        copy.style.position = 'fixed'
        copy.style.opacity = '0'
        document.body.appendChild(copy)
        copy.select()

        try {
            document.execCommand('copy')
            done()
        } catch {
            showToast('Не удалось скопировать', 'error', t('Выдели текст и скопируй вручную.'))
        } finally {
            copy.remove()
        }
    }

    if (navigator.clipboard?.writeText) {
        navigator.clipboard.writeText(text).then(done).catch(fallback)
    } else {
        fallback()
    }
}

export function finishLyrics(): void {
    if (!uiState.currentTrack) return

    const track = uiState.currentTrack
    const lrc = serializeLrc(uiState.syncLines)
    const existing = getSavedLyrics(track.title, track.artist)

    const saved = saveLyrics({
        title: track.title,
        artist: track.artist,
        duration: track.duration,
        lrc,
        savedAt: Date.now(),
        coverUrl: track.coverUrl ?? existing?.coverUrl,
        album: track.albumName ?? existing?.album,
        sections: copySections(),
        trackId: track.id,
        words: uiState.importedWords,
        // Из файла со словами сразу WORD; иначе LRC (WORD из него делается разметкой слов).
        kind: uiState.importedWords?.length ? 'word' : 'lrc',
    })

    uiState.importedWords = undefined

    // Не записалось: черновики не трогаем, чтобы разметку можно было сохранить ещё раз.
    if (!saved) return

    clearTextDraft(track.artist, track.title)

    showToast(
        t('Текст добавлен'),
        'success',
        t('Он уже доступен или появится после смены трека или перезапуска.'),
    )

    deleteDraft(track.artist, track.title)

    renderDoneScreen(lrc)
}

export function renderDoneScreen(lrc: string): void {
    if (!uiState.content) return

    uiState.currentMode = 'done'
    setContent()

    const wrapper = document.createElement('div')
    wrapper.id = 'hokensync-done'

    const inner = document.createElement('div')
    inner.id = 'hokensync-done-inner'

    const title = document.createElement('div')
    title.id = 'hokensync-done-title'
    title.textContent = t('Готово')

    const description = document.createElement('div')
    description.id = 'hokensync-done-text'
    description.textContent = t('Текст для этой песни добавлен и сохранён. Теперь HokenSync сможет подставлять его в функциональном меню текста песни.')

    const preview = document.createElement('div')
    preview.id = 'hokensync-preview'
    preview.textContent = lrc

    const buttons = document.createElement('div')
    buttons.id = 'hokensync-buttons'

    buttons.appendChild(createButton(t('Закрыть'), () => uiState.navigation.closeEditor(), 'primary ml-auto'))

    inner.appendChild(title)
    inner.appendChild(description)
    inner.appendChild(preview)
    inner.appendChild(buttons)

    wrapper.appendChild(inner)
    uiState.content.appendChild(wrapper)
}