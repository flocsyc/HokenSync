import {
    getCachedLyrics,
    hasLyricsNotFound,
    hasLyricsUncertain,
    clearLyricsCache,
    attachCoverToEditedLyrics,
    attachTrackIdToEditedLyrics,
} from '../lyrics-cache'
import { getCachedVariants } from '../lyrics-find'
import { isStopArmed, onStopChange, toggleStopAfterTrack } from '../stop-after-track'
import {
    getSavedLyrics,
    isCustomLyricsDisabled,
    isFoundDisabled,
    isLyricsOff,
    loadDraft,
    loadTextDraft,
    saveLyrics,
    setCustomLyricsDisabled,
    setFoundDisabled,
    setLyricsOff,
} from '../storage'
import { getHokenSearchFailure, isHokenSearchRunning } from '../yandex/lyrics-model'
import { getLyricsSource, refreshNativeLyrics } from '../lyrics-source'
import { setContent, createButton, stopLyricsMenuWatch } from './common'
import { renderFoundTextEditor, whenFoundSaved } from './editor'
import { showDeleteConfirm } from './confirm-dialog'
import { uiState } from './state'
import { showToast } from './toast'

import { t } from '../i18n'
import { switchLyricsSource } from '../lyrics-preference'
import { getCurrentTrack as currentTrackForChips } from '../pulsesync'
import { foundOverNative } from '../lyrics-preference'
import { derror } from '../log'
import { closeStreamPanel, ICON_STREAM, isStreamPanelOpen, openStreamPanel, STREAM_BUTTON_ATTRIBUTE } from './stream-panel'
// Значки нарисованы линиями, а не текстовыми символами: так они всегда ровно по центру плитки.
const ICON_CHECK = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>'
const ICON_PLUS = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>'
const ICON_TRASH = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 7h14"/><path d="M9.5 7V4.8h5V7"/><path d="M6.6 7l.9 11.4a2 2 0 0 0 2 1.8h5a2 2 0 0 0 2-1.8L17.4 7"/><path d="M10.2 11v5.2M13.8 11v5.2"/></svg>'
const ICON_NOTE = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 18V6.5l10-2V16"/><circle cx="6.8" cy="18" r="2.4"/><circle cx="16.8" cy="16" r="2.4"/></svg>'

export async function renderLyricsMenu(): Promise<void> {
    if (!uiState.content || !uiState.currentTrack) return

    uiState.editingFound = false
    uiState.currentMode = 'text'
    setContent()

    const track = uiState.currentTrack
    await whenFoundSaved()
    await refreshNativeLyrics(track)

    const lyricsOff = isLyricsOff(track.artist, track.title)
    // Найденный текст отключён вручную: для меню HokenSync будто ничего не нашёл.
    const foundOff = isFoundDisabled(track.artist, track.title)
    const cached = foundOff ? null : await getCachedLyrics(track.title, track.artist)
    const uncertain = !foundOff && (Boolean(getCachedVariants(track)?.length) || (await hasLyricsUncertain(track.title, track.artist)))

    if (!uiState.content || !uiState.currentTrack || uiState.currentTrack.title !== track.title || uiState.currentTrack.artist !== track.artist) {
        return
    }

    // Правленому найденному тексту дописываем обложку, чтобы у него был значок в «Мои тексты».
    if (cached?.edited && !cached.coverUrl && track.coverUrl) {
        void attachCoverToEditedLyrics(track.title, track.artist, track.coverUrl).catch(() => undefined)
    }

    // Старым текстам дописываем id песни: по нему песню можно включить из «Мои тексты».
    if (cached?.edited && !cached.trackId && track.id) {
        void attachTrackIdToEditedLyrics(track.title, track.artist, track.id).catch(() => undefined)
    }

    const saved = getSavedLyrics(track.title, track.artist)

    if (saved && !saved.trackId && track.id) saveLyrics({ ...saved, trackId: track.id })

    const source = getLyricsSource(track)

    const wrapper = document.createElement('div')
    wrapper.id = 'hokensync-warning'

    const icon = document.createElement('div')
    icon.id = 'hokensync-warning-icon'

    const title = document.createElement('div')
    title.id = 'hokensync-warning-title'

    const description = document.createElement('div')
    description.id = 'hokensync-warning-description'

    // Состояние окна задаёт цвет и форму значка, чтобы «есть свой текст» и «нет текста» различались с первого взгляда.
    if (saved) {
        const ownDisabled = isCustomLyricsDisabled(saved.artist, saved.title)

        wrapper.classList.add('hokensync-state-saved')
        wrapper.classList.toggle('hokensync-state-off', ownDisabled)
        icon.innerHTML = ICON_CHECK
        title.textContent = ownDisabled ? t('Свой текст отключён') : t('Свой текст добавлен')
        description.textContent = t('Можно поправить таймкоды отдельных строк или удалить текст и добавить заново.')
    } else if (source === 'native' && Boolean(track.id) && foundOverNative(track.id, cached) && cached?.syncedLyrics?.trim()) {
        // У песни есть текст Яндекса, но выбран текст HokenSync.
        wrapper.classList.add('hokensync-state-found')
        icon.innerHTML = ICON_NOTE
        title.textContent = t('Текст подставлен HokenSync')
        description.textContent = t('Вместо текста Яндекс Музыки показывается текст HokenSync.')
    } else if (source === 'native') {
        wrapper.classList.add('hokensync-state-native')
        icon.innerHTML = ICON_NOTE
        title.textContent = t('Текст подставлен Яндекс Музыкой')
        description.textContent = t('Показывается официальный текст Яндекс Музыки.')
    } else if (cached?.syncedLyrics?.trim()) {
        wrapper.classList.add('hokensync-state-found')
        icon.innerHTML = ICON_NOTE

        if (cached.foundBy === 'hokensync') {
            title.textContent = t('Текст подставлен HokenSync')
            description.textContent = t('Он подставляется автоматически. Если не подходит, открой «Редактор текста», вкладку «Свой текст» и нажми «Найти текст».')
        } else {
            title.textContent = t('Найден текст PulseSync / LRCLIB')
            description.textContent = t('HokenSync может использовать найденную синхронизацию.')
        }
    } else if (uncertain) {
        wrapper.classList.add('hokensync-state-found')
        icon.innerHTML = ICON_NOTE
        title.textContent = t('В интернете есть текст')
        description.textContent = t('HokenSync нашёл варианты, но не подставил их сам: они могут не подходить. Выбрать можно в «Добавить свой текст» → «Найти текст».')
    } else {
        wrapper.classList.add('hokensync-state-empty')
        icon.innerHTML = ICON_PLUS
        title.textContent = t('Своего текста пока нет')
        description.textContent = t('Добавь текст песни и синхронизируй его с музыкой.')
    }

    // Состояние «текст отключён тумблером» накладывается поверх обычного и переключается на месте, с анимацией, без перерисовки окна.
    const normalState = { icon: icon.innerHTML, title: title.textContent ?? '', description: description.textContent ?? '' }
    const offState = {
        icon: ICON_NOTE,
        title: t('Текст отключён'),
        description: t('Для этой песни текст не ищется и не показывается, как будто его нет. Включи его тумблером ниже.'),
    }
    const wasOffClass = wrapper.classList.contains('hokensync-state-off')

    const applyTextState = (off: boolean, animate: boolean): void => {
        const apply = (): void => {
            const state = off ? offState : normalState

            icon.innerHTML = state.icon
            title.textContent = state.title
            description.textContent = state.description
        }

        wrapper.classList.toggle('hokensync-lyrics-off', off)
        wrapper.classList.toggle('hokensync-state-off', off || wasOffClass)

        if (!animate) {
            apply()
            return
        }

        const parts = [icon, title, description]

        for (const part of parts) part.classList.add('hokensync-swap')

        window.setTimeout(() => {
            apply()
            for (const part of parts) part.classList.remove('hokensync-swap')
        }, 170)
    }

    applyTextState(lyricsOff, false)

    // Тихая плашка в углу: у песни есть незавершённая разметка или набранный, но не размеченный текст.
    const hasDraft = !saved && Boolean(loadDraft(track.artist, track.title))
    const hasTypedText = !saved && !hasDraft && Boolean(loadTextDraft(track.artist, track.title).trim())

    if (hasDraft || hasTypedText) {
        const pill = document.createElement('div')
        pill.className = 'hokensync-draft-pill'

        const dot = document.createElement('span')
        dot.className = 'hokensync-draft-dot'

        const label = document.createElement('span')
        label.textContent = hasDraft ? t('Есть незавершённая разметка') : t('Есть набранный текст')

        pill.appendChild(dot)
        pill.appendChild(label)
        wrapper.appendChild(pill)
    }

    // Статус текста — значок в левом верхнем углу; само описание показывается подсказкой при наведении.
    const memoryStatus = document.createElement('button')
    memoryStatus.type = 'button'
    memoryStatus.id = 'hokensync-memory-status'

    const memoryIcon = document.createElement('span')
    memoryIcon.id = 'hokensync-memory-icon'

    const memoryText = {
        set textContent(value: string) {
            memoryStatus.dataset.hsTip = value
            memoryStatus.setAttribute('aria-label', value)
        },
    }

    const updateMemoryStatus = async (): Promise<void> => {
        if (!uiState.content || !uiState.currentTrack || uiState.currentTrack.title !== track.title || uiState.currentTrack.artist !== track.artist) {
            stopLyricsMenuWatch()
            return
        }

        const latestCached = await getCachedLyrics(track.title, track.artist)
        const latestNotFound = await hasLyricsNotFound(track.title, track.artist)
        const currentSource = getLyricsSource(track)

        if (currentSource === 'native') {
            memoryIcon.textContent = '☁️'
            memoryText.textContent = t('Для этой песни сохранение текста не требуется.')
            memoryStatus.className = 'hokensync-memory-status hokensync-memory-status-not-required'
            stopLyricsMenuWatch()
            return
        }

        if (latestCached?.syncedLyrics?.trim()) {
            memoryIcon.textContent = '💾'
            memoryText.textContent = latestCached.foundBy === 'hokensync'
                ? t('Текст найден HokenSync и подставляется автоматически.')
                : t('Текст для этой песни подставляется автоматически.')
            memoryStatus.className = 'hokensync-memory-status hokensync-memory-status-saved'
            stopLyricsMenuWatch()
            return
        }

        // Найденные варианты важнее старой метки «не найден»: она могла появиться, пока HokenSync ещё не искал сам.
        if (getCachedVariants(track)?.length || (await hasLyricsUncertain(track.title, track.artist))) {
            memoryIcon.textContent = '🔎'
            memoryText.textContent = t('В интернете есть текст, но HokenSync не уверен, что он подходит.')
            memoryStatus.className = 'hokensync-memory-status hokensync-memory-status-empty'
            stopLyricsMenuWatch()
            return
        }

        if (latestNotFound) {
            memoryIcon.textContent = '📛'
            memoryText.textContent = t('Текст для этой песни не найден.')
            memoryStatus.className = 'hokensync-memory-status hokensync-memory-status-not-found'
            stopLyricsMenuWatch()
            return
        }

        if (isHokenSearchRunning(track.title, track.artist)) {
            memoryIcon.textContent = '📥'
            memoryText.textContent = t('Поиск текста к этой песне в интернете.')
            memoryStatus.className = 'hokensync-memory-status hokensync-memory-status-saving'
            return
        }

        const failure = getHokenSearchFailure(track.title, track.artist)

        if (failure) {
            memoryIcon.textContent = failure === 'network' ? '📡' : '⏳'
            memoryText.textContent = failure === 'limit'
                ? t('LRCLIB ограничил запросы. Повторим чуть позже.')
                : failure === 'server'
                    ? t('Сервер LRCLIB недоступен. Повторим позже.')
                    : t('Нет связи с LRCLIB. Включи VPN или прокси.')
            // Красная плашка только при отсутствии связи; лимит и сбой сервера не зависят от пользователя.
            memoryStatus.className = failure === 'network'
                ? 'hokensync-memory-status hokensync-memory-status-not-found'
                : 'hokensync-memory-status hokensync-memory-status-empty'
            // Таймер меню не гасим: как только связь вернётся и текст найдётся, статус обновится сам.
            return
        }

        // Сюда попадаем, когда ни своего, ни найденного, ни синхронизированного текста Яндекса нет:
        // «сохранение не требуется» здесь было бы неправдой.
        memoryIcon.textContent = '☁️'
        memoryText.textContent = t('Готового текста пока нет.')
        memoryStatus.className = 'hokensync-memory-status hokensync-memory-status-empty'
        stopLyricsMenuWatch()
    }

    void updateMemoryStatus()
    stopLyricsMenuWatch()
    uiState.lyricsMenuWatchTimer = window.setInterval(() => void updateMemoryStatus(), 500)

    memoryStatus.appendChild(memoryIcon)

    const buttons = document.createElement('div')
    buttons.id = 'hokensync-buttons'

    // Найденный текст есть, а своего нет: кнопка называется «Редактор текста» и открывает вкладку «Найденный текст».
    // Набранный текст или черновик не прячем: с ними открываем «Свой текст», как раньше.
    // Выбран текст HokenSync: либо текста Яндекса нет, либо HokenSync выбран (вручную или потому, что у него пословная разметка).
    const hokenSelected = source !== 'native' || foundOverNative(track.id, cached)
    const hasFound = !saved && hokenSelected && Boolean(cached?.syncedLyrics?.trim())
    const openFound = hasFound && !hasDraft && !hasTypedText

    const addButton = createButton(
        saved ? t('Изменить свой текст') : hasFound ? t('Редактор текста') : t('Добавить свой текст'),
        () => {
            if (openFound) {
                renderFoundTextEditor()
                return
            }

            uiState.navigation.showTextEditor()
        },
        saved ? 'hokensync-edit-text-btn' : 'primary',
    )

    const clearCacheButton = createButton('', () => {
        showDeleteConfirm(
            async () => {
                try {
                    await clearLyricsCache()
                    showToast('Сохранённые тексты удалены', 'delete', t('Свои тексты и найденные тексты, которые ты правил, остались.'))
                    void updateMemoryStatus()
                } catch (error) {
                    derror('[HokenSync] Не удалось очистить базу текстов:', error)
                    showToast('Не удалось очистить', 'error', t('Сохранённые тексты не удалены.'))
                }
            },
            {
                title: t('Очистить сохранённые тексты?'),
                descriptionBefore: t('Все автоматически сохранённые тексты '),
                highlightedText: 'LRCLIB / PulseSync',
                descriptionAfter: t(' будут удалены. Свои тексты и найденные тексты, которые ты правил, останутся.'),
                icon: '🗑️',
                countdownSeconds: 3,
            },
        )
    })
    clearCacheButton.id = 'hokensync-cache-clear-btn'
    // Значок корзины нарисован прямо в кнопке: картинка-маска из стилей в приложении могла не загрузиться, и кнопка становилась невидимой.
    clearCacheButton.innerHTML = ICON_TRASH
    clearCacheButton.title = t('Очистить сохранённые тексты')
    clearCacheButton.setAttribute('aria-label', t('Очистить сохранённые тексты'))

    const myLyricsButton = createButton(
        t('Мои тексты'),
        () => uiState.navigation.showSavedLyricsList(),
    )

    // «Поток исполнителей»: значок справа от «Мои тексты». Панель открывается справа, а окно HokenSync закрывается, чтобы не мешать.
    const streamButton = createButton('', () => {
        if (isStreamPanelOpen()) {
            closeStreamPanel()

            return
        }

        uiState.navigation.closeEditor()
        openStreamPanel()
    })

    streamButton.id = 'hokensync-stream-btn'
    streamButton.setAttribute(STREAM_BUTTON_ATTRIBUTE, '')
    streamButton.setAttribute('aria-label', t('Поток исполнителей'))
    streamButton.innerHTML = ICON_STREAM
    streamButton.classList.toggle('is-active', isStreamPanelOpen())

    const closeButton = createButton(
        t('Закрыть'),
        () => uiState.navigation.closeEditor(),
        'ml-auto',
    )

    buttons.appendChild(addButton)
    buttons.appendChild(myLyricsButton)
    buttons.appendChild(streamButton)
    buttons.appendChild(closeButton)

    wrapper.appendChild(clearCacheButton)
    // Тумблер «Текст песни» стоит вверху по центру, над значком и заголовком.
    wrapper.appendChild(createLyricsOffToggle(track, lyricsOff, applyTextState))
    wrapper.appendChild(icon)
    wrapper.appendChild(title)
    wrapper.appendChild(description)

    // Метки источников сворачиваются, когда текст отключён: сворачивание плавное, окно не перерисовывается.
    const chipsHolder = document.createElement('div')
    const chipsInner = document.createElement('div')

    chipsHolder.className = 'hokensync-collapse'
    chipsInner.appendChild(createSourceChips(track, saved, source, cached))
    chipsHolder.appendChild(chipsInner)
    wrapper.appendChild(chipsHolder)
    wrapper.appendChild(memoryStatus)
    // Значок остановки стоит в левом углу, прямо под значком статуса текста (он в левом верхнем углу).
    wrapper.appendChild(createStopAfterButton())
    // «Текст не подходит» — под значком остановки. Есть найденный текст: убирает его для этой песни; уже убран: возвращает.
    if (hasFound || foundOff) wrapper.appendChild(createMisfitButton(track, foundOff))
    wrapper.appendChild(buttons)

    uiState.content.appendChild(wrapper)
}


// «Остановить после этого трека» для стримов: значок в левом углу окна, подсказка — в стиле остальных.
const ICON_STOP_AFTER =
    '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8.6"/><rect class="hs-sa-square" x="8.9" y="8.9" width="6.2" height="6.2" rx="1.4"/></svg>'

function createStopAfterButton(): HTMLElement {
    const button = createButton('', () => {
        const on = toggleStopAfterTrack()

        syncState()
        showToast(on ? 'Остановка после трека' : 'Остановка отменена', on ? 'success' : 'delete', on ? t('Песня доиграет до конца с затуханием, потом воспроизведение встанет на паузу.') : t('Воспроизведение продолжится как обычно.'))
    })

    function syncState(): void {
        const on = isStopArmed()

        button.classList.toggle('is-armed', on)
        button.setAttribute('aria-pressed', String(on))
        button.setAttribute('aria-label', on ? t('Отменить остановку после трека') : t('Остановить после этого трека'))
    }

    button.id = 'hokensync-stop-after-btn'
    button.innerHTML = ICON_STOP_AFTER
    syncState()

    // Остановка сработала сама или её отменили в другом месте (на странице текста): значок в меню следует за состоянием.
    const unsubscribe = onStopChange(() => {
        if (!button.isConnected) {
            unsubscribe()
            return
        }

        syncState()
    })

    return button
}

// «Текст не подходит»: значок под значком остановки. Делает то же, что «Оставить без текста» в редакторе найденного текста:
// найденный текст не ищется и не показывается для этой песни (свой текст и текст Яндекса не затрагиваются).
// Когда найденный текст уже убран, та же кнопка возвращает его: иначе из меню вернуть его было бы нечем.
const ICON_MISFIT =
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4.5 7h9M4.5 12h6M4.5 17h9"/><path d="M16.2 11.2l4.6 4.6M20.8 11.2l-4.6 4.6"/></svg>'
const ICON_MISFIT_RESTORE =
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4.5 7h9M4.5 12h6M4.5 17h9"/><path d="M18.5 10.8v6M15.5 13.8h6"/></svg>'

function createMisfitButton(track: { artist: string; title: string }, restore: boolean): HTMLElement {
    const button = createButton('', () => {
        if (restore) {
            setFoundDisabled(track.artist, track.title, false)
            showToast('Найденный текст включён', 'success', t('HokenSync снова ищет текст для этой песни.'))
        } else {
            setFoundDisabled(track.artist, track.title, true)
            showToast('Текст не подходит', 'delete', t('Найденный текст убран для этой песни. Вернуть его можно этой же кнопкой.'))
        }

        void renderLyricsMenu()
    })
    const label = restore ? t('Вернуть найденный текст') : t('Текст не подходит')

    button.id = 'hokensync-misfit-btn'
    button.classList.toggle('is-restore', restore)
    button.innerHTML = restore ? ICON_MISFIT_RESTORE : ICON_MISFIT
    button.setAttribute('aria-label', label)

    return button
}

// Тумблер «Текст песни»: включён — текст ищется и показывается, выключен — будто его нет. Меню при этом не перерисовывается.
// Это кнопка (role=switch), чтобы у неё работала общая подсказка в стиле аддона.
function createLyricsOffToggle(
    track: { artist: string; title: string },
    off: boolean,
    applyTextState: (off: boolean, animate: boolean) => void,
): HTMLElement {
    const toggle = document.createElement('button')
    const rail = document.createElement('span')
    const bars = document.createElement('span')
    const thumb = document.createElement('span')
    const copy = document.createElement('span')
    const name = document.createElement('span')
    const state = document.createElement('span')

    toggle.type = 'button'
    toggle.className = 'hs-lt'
    toggle.id = 'hokensync-lyrics-toggle'
    toggle.setAttribute('role', 'switch')
    rail.className = 'hs-lt-rail'
    bars.className = 'hs-lt-bars'
    bars.innerHTML = '<i></i><i></i><i></i><i></i><i></i>'
    thumb.className = 'hs-lt-thumb'
    thumb.innerHTML =
        '<svg viewBox="0 0 24 24" aria-hidden="true"><path class="hs-lt-note" d="M9.5 17.5V7l8-1.6v10"/><circle class="hs-lt-note" cx="7.6" cy="17.6" r="2.1"/><circle class="hs-lt-note" cx="15.6" cy="15.7" r="2.1"/><path class="hs-lt-slash" d="M4.5 4.5l15 15"/></svg>'
    copy.className = 'hs-lt-copy'
    name.className = 'hs-lt-name'
    name.textContent = t('Текст песни')
    state.className = 'hs-lt-state'
    copy.append(name, state)
    rail.append(bars, thumb)
    toggle.append(rail, copy)

    const setEnabled = (enabled: boolean): void => {
        toggle.classList.toggle('is-on', enabled)
        toggle.setAttribute('aria-checked', String(enabled))
        toggle.setAttribute('aria-label', t('Текст песни'))
        state.textContent = enabled ? t('Включён') : t('Отключён')
    }

    setEnabled(!off)

    toggle.addEventListener('click', () => {
        const disabled = toggle.classList.contains('is-on')

        // Ползунок «пружинит» при каждом нажатии.
        toggle.classList.remove('hs-lt-pulse')
        void toggle.offsetWidth
        toggle.classList.add('hs-lt-pulse')

        setLyricsOff(track.artist, track.title, disabled)
        setEnabled(!disabled)
        applyTextState(disabled, true)
    })

    return toggle
}

// Метки на главном экране: какие тексты есть у песни и какой сейчас используется. По метке можно выбрать текст.
function createSourceChips(
    track: { title: string; artist: string },
    saved: ReturnType<typeof getSavedLyrics>,
    source: ReturnType<typeof getLyricsSource>,
    cached: Awaited<ReturnType<typeof getCachedLyrics>>,
): HTMLElement {
    const row = document.createElement('div')
    const caption = document.createElement('span')

    row.className = 'hokensync-source-chips'
    caption.className = 'hokensync-source-caption'
    caption.textContent = t('Тексты:')

    const current = currentTrackForChips()
    const ownActive = Boolean(saved) && !isCustomLyricsDisabled(saved!.artist, saved!.title)
    const hasFound = Boolean(cached?.syncedLyrics?.trim())
    // У песни есть текст Яндекса, но пользователь выбрал текст HokenSync.
    const preferHoken = source === 'native' && hasFound && Boolean(current) && foundOverNative(current!.id, cached)
    const nativeActive = !ownActive && source === 'native' && !preferHoken
    const foundActive = !ownActive && hasFound && (source !== 'native' || preferHoken)

    const rerender = (): void => {
        void renderLyricsMenu()
    }

    const disableOwn = (): void => {
        if (!saved) return

        setCustomLyricsDisabled(saved.artist, saved.title, true)
        showToast('Свой текст отключён', 'info', t('Он сохранён, но не используется. Покажется текст Яндекса или PulseSync, если он есть.'))
        rerender()
    }

    const add = (label: string, active: boolean, hint: string, onPick: () => void): void => {
        const chip = document.createElement('button')

        chip.type = 'button'
        chip.className = active ? 'hokensync-source-chip active' : 'hokensync-source-chip'
        chip.textContent = label
        chip.title = active ? t('Сейчас используется этот текст') : hint
        chip.setAttribute('aria-pressed', String(active))
        chip.addEventListener('click', () => {
            if (!active) onPick()
        })
        row.appendChild(chip)
    }

    if (saved) {
        add(t('Свой'), ownActive, t('Использовать свой текст'), () => {
            setCustomLyricsDisabled(saved.artist, saved.title, false)
            showToast('Свой текст включён', 'success', t('Он снова используется для этой песни.'))
            rerender()
        })
    }

    // С текстом Яндекса можно свободно переключаться на текст HokenSync и обратно (свой текст при этом отключается).
    const pickNative = (toHoken: boolean) => (): void => {
        if (saved && ownActive) setCustomLyricsDisabled(saved.artist, saved.title, true)

        if (!current) {
            rerender()
            return
        }

        void switchLyricsSource(current, toHoken).then(rerender)
    }

    if (source === 'native') {
        add(t('Яндекс Музыка'), nativeActive, t('Использовать текст Яндекс Музыки'), pickNative(false))
        // Метка найденного текста только если он есть: нет текста от HokenSync — нет и метки.
        if (hasFound) {
            add(cached?.foundBy !== 'hokensync' ? 'PulseSync' : 'HokenSync', foundActive, t('Использовать текст HokenSync'), pickNative(true))
        }
    } else if (hasFound) {
        add(cached?.foundBy === 'hokensync' ? 'HokenSync' : 'PulseSync', foundActive, t('Использовать найденный текст'), disableOwn)
    }

    // Текстов нет совсем: ни подписи «Тексты:», ни пустого ряда.
    if (row.childElementCount === 0) {
        row.hidden = true
        return row
    }

    row.prepend(caption)

    return row
}
