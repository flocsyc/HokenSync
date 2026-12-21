import {
    deleteDraft,
    deleteLyrics,
    getAllSavedLyrics,
    getPublishedMark,
    getSavedLyrics,
    getStorageUsage,
    loadTrash,
    savedKind,
    type SavedLyrics,
} from '../storage'
import {
    createButton,
    setContent,
} from './common'
import { uiState } from './state'
import { showBanner, showToast, type StatusBanner } from './toast'
import { createBackup, restoreBackup } from '../data-backup'
import { ICONS } from './icons'
import { deleteCachedLyrics, getCachedLyrics, getEditedCachedLyrics, saveCachedLyrics } from '../lyrics-cache'
import { playTrackFromLibrary } from './track-guard'
import { showDeleteConfirm } from './confirm-dialog'
import { glideThumb, placeThumb } from './segmented'
import { renderTrashScreen } from './trash-screen'
import { askPublish, ICON_PUBLISH, ICON_PUBLISHED } from './publish'

import { t } from '../i18n'
import { toEnhancedLrc } from '../lyricsfile'
import { dlog, dwarn, derror } from '../log'
function sanitizeFileName(value: string): string {
    return value
        .replace(/[<>:"/\\|?*\x00-\x1F]/g, '_')
        .replace(/[. ]+$/g, '')
        .trim() || 'lyrics'
}

type PickerWindow = Window & {
    showSaveFilePicker?: (options?: {
        suggestedName?: string
        types?: Array<{ description?: string; accept?: Record<string, string[]> }>
    }) => Promise<{
        createWritable: () => Promise<{
            write: (data: string) => Promise<void>
            close: () => Promise<void>
        }>
    }>
}

// Сохранение текстового файла: через окно «Сохранить как…», а если его нет в окружении — обычной загрузкой.
async function saveTextFile(
    fileName: string,
    content: string,
    description: string,
    mime: string,
    extension: string,
    onProgress?: (progress: number) => void,
): Promise<boolean> {
    try {
        const showSaveFilePicker = (window as PickerWindow).showSaveFilePicker

        if (showSaveFilePicker) {
            const handle = await showSaveFilePicker({
                suggestedName: fileName,
                types: [{ description, accept: { [mime]: [extension] } }],
            })

            // Файл выбран: с этого момента показываем ход сохранения.
            onProgress?.(0.3)

            const writable = await handle.createWritable()

            onProgress?.(0.55)
            await writable.write(content)
            onProgress?.(0.85)
            await writable.close()
            onProgress?.(1)

            return true
        }

        onProgress?.(0.4)

        const blob = new Blob([content], { type: `${mime};charset=utf-8` })
        const url = URL.createObjectURL(blob)
        const link = document.createElement('a')

        link.href = url
        link.download = fileName
        link.style.display = 'none'

        document.body.appendChild(link)
        link.click()
        link.remove()

        window.setTimeout(() => URL.revokeObjectURL(url), 1000)
        onProgress?.(1)

        return true
    } catch (error) {
        // Пользователь нажал «Отмена» — это не ошибка.
        if (error instanceof DOMException && error.name === 'AbortError') return false

        derror('[HokenSync] Не удалось сохранить файл:', error)
        showToast('Не удалось сохранить файл', 'error', t('Попробуй ещё раз или выбери другую папку.'))

        return false
    }
}

// Сохраняет текст в файл: .lrc (с таймкодами) или .txt (только текст). Используется и в «Моих текстах», и в «Версиях».
export async function downloadLyricsFile(artist: string, title: string, content: string, kind: 'lrc' | 'txt' = 'lrc'): Promise<void> {
    const extension = kind === 'lrc' ? '.lrc' : '.txt'
    const fileName = `${sanitizeFileName(artist)} - ${sanitizeFileName(title)}${extension}`

    let banner = null as StatusBanner | null

    const done = await saveTextFile(fileName, content, kind === 'lrc' ? t('LRC файл') : t('Текстовый файл'), 'text/plain', extension, (progress) => {
        if (!banner) {
            banner = showBanner({ title: kind === 'lrc' ? t('Сохраняю LRC…') : t('Сохраняю текст…'), description: fileName, icon: ICONS.download, tone: 'info', progress })
            return
        }

        banner.update({ progress })
    })

    if (!banner) return

    if (done) {
        // Даём заливке доехать до конца, потом меняем надпись на «сохранён».
        await new Promise((resolve) => window.setTimeout(resolve, 950))
        banner.update({ title: kind === 'lrc' ? t('LRC сохранён') : t('Текст сохранён'), icon: ICONS.check, tone: 'success', progress: 1 })
        banner.close(1500)
    } else {
        // Ошибка при записи: уведомление об ошибке уже показано, баннер убираем.
        banner.close()
    }
}

// LRC своего текста. Если у текста есть пословная разметка, файл расширенный (Enhanced LRC): метки <мм:сс.хх> перед каждым словом,
// строки с таймкодами остаются обычными, поэтому плееры без поддержки слов читают его как простой LRC.
async function downloadLrc(saved: Pick<SavedLyrics, 'artist' | 'title' | 'lrc' | 'words' | 'kind'>): Promise<void> {
    await downloadLyricsFile(saved.artist, saved.title, savedKind(saved) === 'word' && saved.words?.length ? toEnhancedLrc(saved.lrc, saved.words) : saved.lrc, 'lrc')
}

async function exportBackup(): Promise<void> {
    const backup = await createBackup()

    if (!backup.count) {
        showToast('Нечего сохранять', 'warning', t('Своих текстов пока нет.'))
        return
    }

    const saved = await saveTextFile(backup.fileName, backup.content, t('Резервная копия HokenSync'), 'application/json', '.json')

    if (saved) {
        showToast('Копия сохранена', 'success', t('Текстов в файле: {count}. Храни его в надёжном месте.', { count: backup.count }))
    }
}

function importBackup(): void {
    const input = document.createElement('input')

    input.type = 'file'
    input.accept = '.json,application/json'

    input.addEventListener('change', () => {
        const file = input.files?.[0]

        if (!file) return

        void file.text().then(async (content) => {
            try {
                const result = await restoreBackup(content)

                showToast(
                    t('Копия загружена'),
                    'success',
                    t('Добавлено: {added}, обновлено: {updated}, пропущено: {skipped}.', { added: result.added, updated: result.updated, skipped: result.skipped }),
                )

                renderSavedLyricsList()
            } catch (error) {
                showToast('Не удалось загрузить', 'error', error instanceof Error ? error.message : t('Файл повреждён.'))
            }
        })
    })

    input.click()
}

// Какой список показан: свои тексты, найденные (которые ты правил) или все вместе. Помнится до перезапуска приложения.
type LibraryFilter = 'own' | 'found' | 'all'

let libraryFilter: LibraryFilter = 'all'

// Строка списка: свой текст или найденный, который ты правил.
type LibraryEntry = Pick<SavedLyrics, 'artist' | 'title' | 'lrc' | 'savedAt' | 'coverUrl' | 'trackId'> & {
    found: boolean
    // Кто нашёл текст: HokenSync или PulseSync (только у найденных).
    foundBy?: string
}

export function renderSavedLyricsList(): void {
    if (!uiState.content) {
        return
    }

    uiState.currentMode = 'text'
    setContent()

    const ownLyrics: LibraryEntry[] = getAllSavedLyrics().map((saved) => ({ ...saved, found: false }))
    let foundLyrics: LibraryEntry[] = []
    let foundLoaded = false

    // Что показано сейчас, зависит от выбранного фильтра.
    const currentEntries = (): LibraryEntry[] => {
        if (libraryFilter === 'own') return ownLyrics
        if (libraryFilter === 'found') return foundLyrics

        return [...ownLyrics, ...foundLyrics].sort((a, b) => b.savedAt - a.savedAt)
    }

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
    title.textContent = t('Мои тексты')

    const description = document.createElement('div')
    description.className = 'hokensync-library-description'

    headerText.appendChild(title)
    headerText.appendChild(description)

    const count = document.createElement('div')
    count.className = 'hokensync-library-count'

    // Подпись и счётчик зависят от выбранного фильтра.
    const updateHeader = (): void => {
        const total = currentEntries().length

        description.textContent =
            libraryFilter === 'own'
                ? t('Тексты, которые ты добавил вручную')
                : libraryFilter === 'found'
                    ? t('Найденные тексты, которые ты правил')
                    : t('Твои тексты и найденные, которые ты правил')

        const last = total % 10
        const lastTwo = total % 100

        count.textContent =
            total === 0
                ? t('Текстов пока нет')
                : t(last === 1 && lastTwo !== 11 ? '{n} текст' : last >= 2 && last <= 4 && (lastTwo < 12 || lastTwo > 14) ? '{n} текста' : '{n} текстов', { n: total })
    }

    updateHeader()

    header.appendChild(headerIcon)
    header.appendChild(headerText)
    header.appendChild(count)

    const searchWrapper = document.createElement('div')
    searchWrapper.className = 'hokensync-library-search'

    const searchIcon = document.createElement('span')
    searchIcon.className = 'hokensync-library-search-icon'
    searchIcon.innerHTML = `
        <svg
            viewBox="0 0 24 24"
            aria-hidden="true"
        >
            <circle cx="11" cy="11" r="6.5"></circle>
            <path d="M16 16L21 21"></path>
        </svg>
    `

    const searchInput = document.createElement('input')
    searchInput.type = 'text'
    searchInput.placeholder =
        t('Поиск по названию или исполнителю')
    searchInput.autocomplete = 'off'
    searchInput.spellcheck = false

    searchWrapper.appendChild(searchIcon)
    searchWrapper.appendChild(searchInput)

    const list = document.createElement('div')
    list.id = 'hokensync-saved-lyrics-list'

    const empty = document.createElement('div')
    empty.className = 'hokensync-library-empty'

    const renderList = (query = ''): void => {
        list.innerHTML = ''

        const entries = currentEntries()

        const normalizedQuery =
            query.trim().toLocaleLowerCase()

        const filtered = entries.filter((saved) => {
            if (!normalizedQuery) {
                return true
            }

            return (
                saved.title
                    .toLocaleLowerCase()
                    .includes(normalizedQuery) ||
                saved.artist
                    .toLocaleLowerCase()
                    .includes(normalizedQuery)
            )
        })

        if (!filtered.length) {
            if (entries.length) {
                empty.textContent = t('По этому запросу ничего не найдено.')
            } else if (!foundLoaded && libraryFilter !== 'own') {
                empty.textContent = t('Загружаю найденные тексты…')
            } else if (libraryFilter === 'found') {
                empty.textContent = t('Правленых найденных текстов пока нет.')
            } else if (libraryFilter === 'all') {
                empty.textContent = t('Пока нет ни своих, ни правленых найденных текстов.')
            } else {
                empty.textContent = t('Пока нет сохранённых собственных текстов.')
            }

            list.appendChild(empty)
            return
        }

        for (const saved of filtered) {
            const row = document.createElement('div')
            row.className = saved.found
                ? 'hokensync-saved-lyrics-row hokensync-saved-found'
                : 'hokensync-saved-lyrics-row'

            const icon = document.createElement('div')
            icon.className = 'hokensync-saved-lyrics-icon'

            if (saved.coverUrl) {
                const cover = document.createElement('img')

                cover.src = saved.coverUrl
                cover.alt = ''
                cover.loading = 'lazy'
                cover.decoding = 'async'

                icon.appendChild(cover)

                cover.addEventListener('error', () => {
                    icon.innerHTML = ''
                    icon.textContent = '♪'
                    icon.classList.add('hokensync-cover-fallback')
                }, { once: true })
            } else {
                icon.textContent = '♪'
            }

            const info = document.createElement('div')
            info.className = 'hokensync-saved-lyrics-info'

            const trackTitle = document.createElement('div')
            trackTitle.className =
                'hokensync-saved-lyrics-title'
            trackTitle.textContent = saved.title

            const artist = document.createElement('div')
            artist.className =
                'hokensync-saved-lyrics-artist'
            artist.textContent =
                (saved.artist || t('Неизвестный исполнитель')) +
                (saved.found ? t(' · найден {source}', { source: saved.foundBy ?? 'PulseSync' }) : '')

            info.appendChild(trackTitle)
            info.appendChild(artist)

            const downloadButton = createButton(
                '',
                () => { void downloadLrc(saved) },
            )

            downloadButton.classList.add(
                'hokensync-saved-lyrics-download',
            )

            downloadButton.title = t('Скачать LRC')
            downloadButton.setAttribute(
                'aria-label',
                t('Скачать LRC: {title}', { title: saved.title }),
            )

            downloadButton.innerHTML = `
                <svg
                    viewBox="0 0 24 24"
                    aria-hidden="true"
                >
                    <path d="M12 4v11"></path>
                    <path d="M7.5 11.5L12 16l4.5-4.5"></path>
                    <path d="M5 20h14"></path>
                </svg>
            `

            // Только для найденных: «это не правка». Раньше выбор версии записывался как правка, и такие тексты накопились в списке.
            // Текст остаётся найденным (и не заменяется автоматически), из «Моих текстов» он уходит.
            const unlistButton = createButton('', () => {
                void (async () => {
                    try {
                        const cached = await getCachedLyrics(saved.title, saved.artist)

                        if (!cached) return

                        const { key: _key, source: _source, ...entry } = cached

                        await saveCachedLyrics({ ...entry, edited: false, picked: true, original: undefined })
                        foundLyrics = foundLyrics.filter((item) => !(item.title === saved.title && item.artist === saved.artist))
                        refresh()
                    } catch (error) {
                        dwarn('[HokenSync] Не удалось убрать текст из списка:', error)
                        showToast('Не удалось убрать', 'error', t('Текст остался в списке.'))
                    }
                })()
            })

            unlistButton.classList.add('hokensync-saved-lyrics-download', 'hokensync-saved-lyrics-unlist')
            unlistButton.title = t('Убрать из списка: это не правка, текст останется найденным')
            unlistButton.setAttribute('aria-label', t('Убрать из списка: {title}', { title: saved.title }))
            unlistButton.innerHTML = `
                <svg viewBox="0 0 24 24" aria-hidden="true">
                    <circle cx="12" cy="12" r="8"></circle>
                    <path d="M8.5 12h7"></path>
                </svg>
            `

            const deleteButton = createButton('', () => askDelete(saved))

            deleteButton.classList.add('hokensync-saved-lyrics-delete')
            deleteButton.title = t('Удалить текст')
            deleteButton.setAttribute('aria-label', t('Удалить текст: {title}', { title: saved.title }))
            deleteButton.innerHTML = `
                <svg
                    viewBox="0 0 24 24"
                    aria-hidden="true"
                >
                    <path d="M5 7h14"></path>
                    <path d="M9.5 7V4.8h5V7"></path>
                    <path d="M6.6 7l.9 11.4a2 2 0 0 0 2 1.8h5a2 2 0 0 0 2-1.8L17.4 7"></path>
                    <path d="M10.2 11v5.2M13.8 11v5.2"></path>
                </svg>
            `

            row.appendChild(icon)
            row.appendChild(info)

            // Публикация в LRCLIB: только для своих текстов. Найденные и так пришли из интернета.
            if (!saved.found) {
                const own = getSavedLyrics(saved.title, saved.artist)
                const mark = getPublishedMark(saved.artist, saved.title)
                const publishButton = createButton('', () => {
                    if (own) void askPublish(own, () => refresh())
                })

                publishButton.classList.add('hokensync-saved-lyrics-download', 'hokensync-saved-lyrics-publish')
                publishButton.classList.toggle('hokensync-published', Boolean(mark))
                publishButton.title = mark
                    ? t('Опубликован в LRCLIB {date}. Нажми, чтобы опубликовать ещё раз', { date: new Date(mark.publishedAt).toLocaleDateString() })
                    : t('Опубликовать в LRCLIB')
                publishButton.setAttribute('aria-label', t('Опубликовать в LRCLIB: {title}', { title: saved.title }))
                publishButton.innerHTML = mark ? ICON_PUBLISHED : ICON_PUBLISH
                publishButton.disabled = !own

                row.appendChild(publishButton)
            }

            if (saved.found) row.appendChild(unlistButton)

            row.appendChild(downloadButton)
            row.appendChild(deleteButton)

            // Нажатие на строку включает песню: плеер сам подставит выбранный текст.
            if (saved.trackId) row.classList.add('hokensync-saved-playable')

            row.addEventListener('click', (event) => {
                // Кнопки справа (скачать, удалить) работают сами.
                if (event.target instanceof Element && event.target.closest('.hokensync-btn')) return

                dlog(`[HokenSync] Нажатие на строку «Мои тексты»: «${saved.title}», id песни ${saved.trackId ?? '—'}`)

                if (!saved.trackId) {
                    showToast(
                        t('Песню пока не включить'),
                        'info',
                        t('Для этого текста ещё не известен id песни. Открой HokenSync на ней в плеере один раз, и она станет доступна здесь.'),
                    )
                    return
                }

                // Без уведомления: когда плеер перейдёт на песню, окно само покажет её меню.
                if (!playTrackFromLibrary(saved.trackId)) {
                    showToast('Не удалось включить', 'error', t('Плеер не принял команду.'))
                }
            })

            list.appendChild(row)
        }
    }

    searchInput.addEventListener('input', () => {
        renderList(searchInput.value)
    })

    // Переключатель «Все / Свои / Найденные»: под выбранной вкладкой перетекает светящаяся плашка, в кнопках числа текстов.
    const filterBar = document.createElement('div')
    filterBar.className = 'hokensync-navtab'
    filterBar.setAttribute('role', 'tablist')

    const filterThumb = document.createElement('span')
    filterThumb.className = 'hokensync-navtab__thumb'
    filterThumb.setAttribute('aria-hidden', 'true')
    filterBar.appendChild(filterThumb)

    const filterOptions: Array<{ key: LibraryFilter; label: string; icon: string }> = [
        {
            key: 'all',
            label: t('Все'),
            icon:
                '<g class="hs-nt-list">' +
                '<circle class="hs-nt-b hs-nt-b1" cx="5.5" cy="6.5" r="1.1"/>' +
                '<circle class="hs-nt-b hs-nt-b2" cx="5.5" cy="12" r="1.1"/>' +
                '<circle class="hs-nt-b hs-nt-b3" cx="5.5" cy="17.5" r="1.1"/>' +
                '<path class="hs-nt-row hs-nt-row1" pathLength="1" d="M9 6.5h9"/>' +
                '<path class="hs-nt-row hs-nt-row2" pathLength="1" d="M9 12h7"/>' +
                '<path class="hs-nt-row hs-nt-row3" pathLength="1" d="M9 17.5h8.5"/>' +
                '</g>' +
                '<path class="hs-nt-track" d="M21.5 4.5v15"/>' +
                '<path class="hs-nt-thumb" d="M21.5 5v5"/>',
        },
        {
            key: 'own',
            label: t('Свои'),
            icon:
                '<path class="hs-nt-doc" d="M4 3.5h9l3.5 3.5v13H4z"/><path class="hs-nt-doc" d="M13 3.5V7h3.5"/>' +
                '<path class="hs-nt-l1" pathLength="1" d="M7 10h6"/>' +
                '<path class="hs-nt-l2" pathLength="1" d="M7 13h4.5"/>' +
                '<path class="hs-nt-l3" pathLength="1" d="M7 16.5h8"/>' +
                '<g class="hs-nt-pen-move"><g class="hs-nt-pen"><path class="hs-nt-pen-body" d="M7 16.5l1-3.2 6.8-6.8a1.6 1.6 0 0 1 2.3 2.3L10.3 15.6z"/><path d="m13 8.3 2.3 2.3"/></g></g>' +
                '<circle class="hs-nt-ink hs-nt-ink1" cx="17.2" cy="18" r=".7"/>' +
                '<circle class="hs-nt-ink hs-nt-ink2" cx="18.6" cy="16.2" r=".55"/>' +
                '<circle class="hs-nt-ink hs-nt-ink3" cx="16.6" cy="19.8" r=".5"/>',
        },
        {
            key: 'found',
            label: t('Найденные'),
            icon:
                '<path class="hs-nt-doc" d="M4 3.5h9l3.5 3.5v13H4z"/><path class="hs-nt-doc" d="M13 3.5V7h3.5"/>' +
                '<path class="hs-nt-fl1" d="M7 10h6"/>' +
                '<path class="hs-nt-fl2" d="M7 13h4.5"/>' +
                '<path class="hs-nt-fl3" d="M7 16.5h5.5"/>' +
                '<g class="hs-nt-lens-move"><circle class="hs-nt-ring" cx="16" cy="16" r="3.6"/><g class="hs-nt-lens"><circle class="hs-nt-lens-glass" cx="16" cy="16" r="3.6"/><path d="m18.6 18.6 3 3"/></g></g>' +
                '<path class="hs-nt-spark hs-nt-sparkA" d="M20.5 4.8v2.4M19.3 6h2.4"/>' +
                '<path class="hs-nt-spark hs-nt-sparkB" d="M21.5 10.5v1.6M20.7 11.3h1.6"/>',
        },
    ]

    const filterItems: Array<{ key: LibraryFilter; button: HTMLButtonElement; label: HTMLElement; badge: HTMLSpanElement }> = []

    const filterIndex = (key: LibraryFilter): number => Math.max(0, filterOptions.findIndex((option) => option.key === key))

    // Список при смене вкладки выплывает с той стороны, куда ушла плашка.
    const playListSwitch = (direction: 1 | -1): void => {
        if (document.documentElement.getAttribute('data-hokensync-anim') === 'off' || typeof list.animate !== 'function') return

        list.animate(
            [
                { opacity: 0, transform: `translateX(${direction * 22}px)`, filter: 'blur(4px)' },
                { opacity: 1, transform: 'none', filter: 'none' },
            ],
            { duration: 360, easing: 'cubic-bezier(.2, .9, .25, 1)' },
        )
    }

    const updateFilter = (): void => {
        const counts: Record<LibraryFilter, number> = {
            own: ownLyrics.length,
            found: foundLyrics.length,
            all: ownLyrics.length + foundLyrics.length,
        }

        filterBar.dataset.filter = libraryFilter

        for (const item of filterItems) {
            item.button.classList.toggle('active', item.key === libraryFilter)
            item.button.setAttribute('aria-selected', String(item.key === libraryFilter))
            item.badge.textContent = item.key === 'own' || foundLoaded ? String(counts[item.key]) : ''
        }

    }

    const refresh = (): void => {
        updateFilter()
        updateHeader()
        renderList(searchInput.value)
        updateTrashButton()
    }

    // Удаление строки списка: свой текст или найденный, который ты правил.
    function askDelete(saved: LibraryEntry): void {
        const name = `${saved.artist || t('Неизвестный исполнитель')} — ${saved.title || t('Без названия')}`

        showDeleteConfirm(
            async () => {
                try {
                    if (saved.found) {
                        await deleteCachedLyrics(saved.title, saved.artist)
                        foundLyrics = foundLyrics.filter((item) => item !== saved)
                    } else {
                        deleteLyrics(saved.artist, saved.title)
                        deleteDraft(saved.artist, saved.title)

                        const index = ownLyrics.indexOf(saved)

                        if (index >= 0) ownLyrics.splice(index, 1)
                    }


                    showToast(
                        t('Текст удалён'),
                        'delete',
                        saved.found ? t('Найденный текст удалён вместе с твоими правками.') : t('Собственный текст удалён. Вернуть его можно кнопкой «Удалённые» внизу списка.'),
                    )

                    refresh()
                } catch (error) {
                    dwarn('[HokenSync] Не удалось удалить текст из списка:', error)
                    showToast('Не удалось удалить', 'error', t('Текст остался в списке.'))
                }
            },
            {
                title: t('Удалить текст?'),
                descriptionBefore: saved.found ? t('Найденный текст для песни ') : t('Собственный текст для песни '),
                highlightedText: name,
                descriptionAfter: saved.found
                    ? t(' будет удалён вместе с твоими правками и метками. Плеер сможет найти его заново.')
                    : t(' будет удалён из HokenSync. Вернуть его можно из «Удалённых» (хранятся 30 дней).'),
                icon: '🥺',
            },
        )
    }

    for (const option of filterOptions) {
        const button = document.createElement('button')
        const text = document.createElement('span')
        const label = document.createElement('span')
        const badge = document.createElement('span')

        button.type = 'button'
        button.className = 'hokensync-navtab-item'
        button.setAttribute('role', 'tab')
        button.innerHTML = `<svg class="hokensync-navtab__svg" viewBox="0 0 24 24" aria-hidden="true">${option.icon}</svg>`

        text.className = 'hokensync-navtab__txt'

        label.className = 'hokensync-navtab__label'
        label.textContent = option.label
        text.appendChild(label)

        // Число текстов: отдельная плашка, чтобы не сливалось с названием.
        badge.className = 'hokensync-navtab__count'
        text.appendChild(badge)
        button.appendChild(text)

        button.addEventListener('click', () => {
            if (libraryFilter === option.key) return

            const from = filterIndex(libraryFilter)
            const to = filterIndex(option.key)

            libraryFilter = option.key
            glideThumb(filterThumb, filterOptions.length, from, to)
            refresh()
            playListSwitch(to > from ? 1 : -1)
        })

        filterBar.appendChild(button)
        filterItems.push({ key: option.key, button, label, badge })
    }

    placeThumb(filterThumb, filterIndex(libraryFilter), filterOptions.length)

    const footer = document.createElement('div')
    footer.id = 'hokensync-library-footer'

    const backButton = createButton(
        t('Назад'),
        () => uiState.navigation.showLyricsMenu(),
    )

    // Копия данных: значки справа от поиска, подсказки заданы в tooltip.ts по классам.
    const saveButton = createButton('', () => void exportBackup(), 'hokensync-library-tool hokensync-library-save')
    saveButton.innerHTML = ICONS.save
    saveButton.setAttribute('aria-label', t('Сохранить копию в файл'))

    const loadButton = createButton('', importBackup, 'hokensync-library-tool hokensync-library-load')
    loadButton.innerHTML = ICONS.upload
    loadButton.setAttribute('aria-label', t('Загрузить копию из файла'))

    const toolbar = document.createElement('div')
    toolbar.className = 'hokensync-library-toolbar'
    toolbar.appendChild(searchWrapper)
    toolbar.appendChild(saveButton)
    toolbar.appendChild(loadButton)

    // Слева заполненность хранилища (когда оно кончится, тексты перестанут сохраняться), справа «Удалённые» и «Назад».
    const usage = getStorageUsage()
    const usagePercent = Math.round(usage.share * 100)
    const usageNote = document.createElement('div')

    usageNote.className = 'hs-storage-note'
    usageNote.classList.toggle('is-warn', usage.share >= 0.85)
    usageNote.textContent = t('Хранилище занято на {n}%', { n: usagePercent })

    const trashButton = createButton('', () => renderTrashScreen())

    function updateTrashButton(): void {
        const trashCount = loadTrash().length

        trashButton.hidden = trashCount === 0
        trashButton.textContent = `${t('Удалённые')} (${trashCount})`
    }

    updateTrashButton()

    footer.style.gap = '8px'
    usageNote.style.marginRight = 'auto'

    footer.appendChild(usageNote)
    footer.appendChild(trashButton)
    footer.appendChild(backButton)

    wrapper.appendChild(header)
    wrapper.appendChild(toolbar)
    wrapper.appendChild(filterBar)
    wrapper.appendChild(list)
    wrapper.appendChild(footer)

    uiState.content.appendChild(wrapper)

    updateFilter()
    renderList()

    // Найденные тексты подгружаем сразу, чтобы в кнопках фильтра были числа.
    void getEditedCachedLyrics()
        .then((edited) => {
            // Пока читали базу, экран могли закрыть.
            if (!filterBar.isConnected) return

            // Найденные тексты, которые уже переделаны в свои, в «Найденных» не показываем: они есть среди своих.
            foundLyrics = edited.filter((entry) => !getSavedLyrics(entry.title, entry.artist)?.fromFound).map((entry) => ({
                title: entry.title,
                artist: entry.artist,
                lrc: entry.syncedLyrics ?? '',
                savedAt: entry.savedAt,
                coverUrl: entry.coverUrl,
                trackId: entry.trackId,
                found: true,
                foundBy: entry.foundBy === 'hokensync' ? 'HokenSync' : 'PulseSync',
            }))
            foundLoaded = true
            refresh()
        })
        .catch((error) => {
            dwarn('[HokenSync] Не удалось прочитать изменённые найденные тексты:', error)
            foundLoaded = true

            if (filterBar.isConnected) refresh()
        })
}