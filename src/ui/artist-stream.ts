// Форма «Потока исполнителей»: выбрать от двух исполнителей, режим (по очереди / вперемешку) и запустить поток.
// Показывается в боковой панели справа (ui/stream-panel.ts).
import { connectAutomatically, extractToken, hasAccess, listPlaylists, setStoredToken, type PlaylistChoice } from '../playlist-api'
import { t } from '../i18n'
import {
    addStreamArtist,
    cachedArtistImage,
    createArtistsPlaylist,
    getPlaylistKind,
    getPlaylistName,
    getStreamState,
    loadArtistImages,
    onStreamChange,
    removeStreamArtist,
    searchArtists,
    setPlaylistKind,
    setPlaylistName,
    setStreamMode,
    startStream,
    stopPlaylist,
    stopStream,
    type StreamArtist,
    type StreamMode,
} from '../artist-stream'
import { getCurrentTrack, readPageEntity, readQueueSnapshot } from '../pulsesync'
import { createButton } from './common'
import { attachTooltip } from './tooltip'
import { artistImage } from '../artist-stream-plan'

// Поиск запускается через столько после последнего введённого символа (Enter и кнопка «Найти» запускают сразу).
const SEARCH_DELAY_MS = 1000
// Столько живёт подпись-«чип» после нажатия на удаление: за это время играет анимация ухода.
const LEAVE_MS = 200

function chip(text: string, onClick: () => void, className: string, label?: string): HTMLButtonElement {
    const button = document.createElement('button')

    button.type = 'button'
    button.className = `hs-as-chip ${className}`
    button.textContent = text
    if (label) button.setAttribute('aria-label', label)
    button.addEventListener('click', onClick)

    return button
}

function initialOf(name: string): string {
    return (Array.from(name.trim())[0] ?? '?').toUpperCase()
}

// Кружок исполнителя: под картинкой лежит первая буква имени, она остаётся, если картинка не загрузилась.
function applyAvatarImage(holder: HTMLElement, image: string | undefined): void {
    if (!image || holder.querySelector('img')) return

    const picture = document.createElement('img')

    picture.alt = ''
    picture.loading = 'lazy'
    picture.referrerPolicy = 'no-referrer'
    picture.draggable = false
    picture.addEventListener('error', () => picture.remove())
    picture.src = image
    holder.appendChild(picture)
}

function avatarChip(name: string, image: string | undefined, onClick: () => void, className: string, label?: string): HTMLButtonElement {
    const button = chip('', onClick, `has-avatar ${className}`, label)
    const holder = document.createElement('span')
    const initial = document.createElement('span')
    const text = document.createElement('span')

    holder.className = 'hs-as-avatar'
    initial.className = 'hs-as-initial'
    initial.textContent = initialOf(name)
    holder.appendChild(initial)
    applyAvatarImage(holder, image)
    text.className = 'hs-as-chip-text'
    text.textContent = name
    button.append(holder, text)

    return button
}

function section(title: string): { root: HTMLElement; body: HTMLElement } {
    const root = document.createElement('div')
    const heading = document.createElement('div')
    const body = document.createElement('div')

    root.className = 'hs-as-section'
    heading.className = 'hs-as-heading'
    heading.textContent = title
    body.className = 'hs-as-body'
    root.append(heading, body)

    return { root, body }
}

// Исполнители, которых можно добавить в один клик: артисты текущей песни, открытой страницы и очереди.
async function suggestions(): Promise<StreamArtist[]> {
    const found = new Map<string, StreamArtist>()
    const add = (id: unknown, name: unknown, image?: string): void => {
        if ((typeof id === 'string' || typeof id === 'number') && typeof name === 'string' && name.trim()) found.set(String(id), image ? { id: String(id), name: name.trim(), image } : { id: String(id), name: name.trim() })
    }

    for (const artist of getCurrentTrack()?.artists ?? []) add(artist.id, artist.name)

    try {
        const page = (await readPageEntity()) as { type?: string; entity?: Record<string, unknown> } | null
        const entity = page?.entity as { artist?: { id?: unknown; name?: unknown }; id?: unknown; name?: unknown } | undefined

        if (page?.type === 'artist' && entity) add(entity.artist?.id ?? entity.id, entity.artist?.name ?? entity.name, artistImage(entity.artist ?? entity))
    } catch {
        // Страница недоступна: остальные подсказки всё равно покажем.
    }

    try {
        const queue = (await readQueueSnapshot()) as { items?: Array<{ artists?: Array<{ id?: unknown; name?: unknown }> }> } | null

        for (const item of queue?.items ?? []) for (const artist of item.artists ?? []) add(artist.id, artist.name, artistImage(artist))
    } catch {
        // Очередь недоступна.
    }

    return [...found.values()].slice(0, 12)
}

interface WantedChip {
    id: string
    label: string
    onClick: () => void
    className: string
    title?: string
    // Чип с кружком-аватаркой (подсказки и результаты поиска): label — имя, image — адрес картинки, если она уже известна.
    avatar?: boolean
    image?: string
}

// Плавно убирает чип: сначала анимация ухода, потом удаление из страницы.
function leave(element: HTMLButtonElement): void {
    element.classList.add('is-leaving')
    element.disabled = true
    window.setTimeout(() => element.remove(), LEAVE_MS)
}

// Приводит набор чипов в host к списку wanted по разнице: новые появляются с анимацией, убранные уходят с анимацией,
// остальные остаются на месте (не перерисовываются и не мигают). animateNew=false — первый показ без анимации.
function syncChips(host: HTMLElement, map: Map<string, HTMLButtonElement>, wanted: readonly WantedChip[], animateNew: boolean): void {
    const ids = new Set(wanted.map((item) => item.id))

    for (const [id, element] of map) {
        if (ids.has(id)) continue

        map.delete(id)
        leave(element)
    }

    wanted.forEach((item, index) => {
        const existing = map.get(item.id)

        if (existing) {
            const text = existing.querySelector('.hs-as-chip-text')

            if (text) {
                if (text.textContent !== item.label) text.textContent = item.label

                const holder = existing.querySelector<HTMLElement>('.hs-as-avatar')

                if (holder) applyAvatarImage(holder, item.image)
            } else if (existing.textContent !== item.label) {
                existing.textContent = item.label
            }

            return
        }

        const element = item.avatar ? avatarChip(item.label, item.image, item.onClick, item.className, item.title) : chip(item.label, item.onClick, item.className, item.title)

        if (animateNew) {
            element.classList.add('is-new')
            element.style.setProperty('--i', String(index))
        }

        map.set(item.id, element)
        host.appendChild(element)
    })
}

// Блок, который плавно сворачивается и разворачивается (стили .hs-as-fold). Свёрнутое содержимое недоступно для фокуса и нажатий.
function fold(content: HTMLElement, open = true): { root: HTMLElement; setOpen: (value: boolean) => void } {
    const root = document.createElement('div')
    const inner = document.createElement('div')

    root.className = 'hs-as-fold'
    inner.appendChild(content)
    root.appendChild(inner)

    const setOpen = (value: boolean): void => {
        root.classList.toggle('is-collapsed', !value)

        if (value) inner.removeAttribute('inert')
        else inner.setAttribute('inert', '')
    }

    setOpen(open)

    return { root, setOpen }
}

// Кнопка в ряду действий, которая плавно появляется и исчезает (ширина и прозрачность), а не пересоздаётся.
function slot(button: HTMLElement): { root: HTMLElement; setShown: (value: boolean) => void } {
    const root = document.createElement('div')

    root.className = 'hs-as-slot'
    root.appendChild(button)

    const setShown = (value: boolean): void => {
        root.classList.toggle('is-gone', !value)

        if (value) root.removeAttribute('inert')
        else root.setAttribute('inert', '')
    }

    return { root, setShown }
}

// Новая подпись кнопки появляется плавно, а не подменяется рывком.
function setLabel(button: HTMLElement, text: string): void {
    if (button.textContent === text) return

    button.textContent = text
    button.classList.remove('hs-as-relabel')
    void button.offsetWidth
    button.classList.add('hs-as-relabel')
}

// Рисует форму потока внутри parent (боковая панель, ui/stream-panel.ts) и обновляет её вместе с состоянием потока.
// Форма строится один раз, дальше меняются только нужные части: поэтому введённый текст не пропадает, а чипы, ползунок порядка
// и блок добавления меняются плавно. Возвращает функцию, которая убирает форму и отписывается от состояния.
export function mountArtistStream(parent: HTMLElement): () => void {
    const wrapper = document.createElement('div')
    const form = document.createElement('div')

    wrapper.className = 'hs-as-wrap'
    form.className = 'hs-as-form'

    // Выбранные исполнители
    const picked = section(t('Исполнители потока'))
    const pickedHint = document.createElement('div')
    const pickedChips = new Map<string, HTMLButtonElement>()

    pickedHint.className = 'hs-as-hint'
    pickedHint.textContent = t('Пока никого. Добавь исполнителей ниже, нужно минимум двое.')
    picked.body.appendChild(pickedHint)

    // Порядок песен: переключатель с ползунком, который плавно переезжает с одного варианта на другой
    const modes = section(t('Порядок песен'))
    const switcher = document.createElement('div')
    const thumb = document.createElement('div')
    const modeButtons = new Map<StreamMode, HTMLButtonElement>()

    switcher.className = 'hs-as-switch'
    thumb.className = 'hs-as-thumb'
    switcher.appendChild(thumb)

    // Пояснение к порядку — подсказка при наведении на таблетку. Неактивная таблетка не disabled, а aria-disabled: у disabled кнопок
    // браузер не присылает события мыши, и подсказка не показывалась бы, пока поток идёт.
    for (const [mode, label, hint] of [
        ['alternate', 'По очереди', 'Исполнители сменяют друг друга: первый, второй, первый…'],
        ['mix', 'Вперемешку', 'Песни всех выбранных исполнителей играют вперемешку.'],
    ] as Array<[StreamMode, string, string]>) {
        const button = document.createElement('button')

        button.type = 'button'
        button.textContent = t(label)
        button.addEventListener('click', () => {
            if (getStreamState().status === 'idle') setStreamMode(mode)
        })
        attachTooltip(button, label, hint)
        modeButtons.set(mode, button)
        switcher.appendChild(button)
    }

    modes.body.appendChild(switcher)

    // Добавление исполнителя: блок сворачивается, пока поток собирается или идёт
    const addHolder = document.createElement('div')
    const addInner = document.createElement('div')
    const add = section(t('Добавить исполнителя'))
    const suggestionBox = document.createElement('div')
    const suggestionHolder = document.createElement('div')
    const suggestionInner = document.createElement('div')
    const searchRow = document.createElement('div')
    const input = document.createElement('input')
    const results = document.createElement('div')
    const message = document.createElement('div')
    const suggestionChips = new Map<string, HTMLButtonElement>()
    const resultChips = new Map<string, HTMLButtonElement>()
    let suggestionList: StreamArtist[] = []
    let searchResults: StreamArtist[] = []
    let searchToken = 0
    let searchTimer = 0

    addHolder.className = 'hs-as-collapse'
    suggestionHolder.className = 'hs-as-collapse'
    suggestionBox.className = 'hs-as-body'
    searchRow.className = 'hs-as-search'
    input.type = 'text'
    input.className = 'hs-as-input'
    input.placeholder = t('Имя исполнителя')
    results.className = 'hs-as-body'
    message.className = 'hs-as-hint'

    const isPicked = (id: string): boolean => getStreamState().artists.some((artist) => artist.id === id)
    const choices = (list: readonly StreamArtist[]): WantedChip[] =>
        list
            .filter((artist) => !isPicked(artist.id))
            .map((artist) => ({
                id: artist.id,
                label: artist.name,
                onClick: () => addStreamArtist(artist),
                className: 'is-add',
                title: t('Добавить исполнителя'),
                avatar: true,
                image: artist.image ?? cachedArtistImage(artist.id),
            }))

    // Подсказки и результаты поиска: уже выбранные исполнители из них уходят, остальные остаются на месте
    const renderChoices = (animate: boolean): void => {
        syncChips(suggestionBox, suggestionChips, choices(suggestionList), animate)
        syncChips(results, resultChips, choices(searchResults), animate)
    }

    const runSearch = async (): Promise<void> => {
        window.clearTimeout(searchTimer)

        const text = input.value.trim()
        const token = (searchToken += 1)

        if (!text) {
            searchResults = []
            message.textContent = ''
            renderChoices(true)

            return
        }

        message.textContent = t('Ищу…')

        try {
            const found = await searchArtists(text)

            if (token !== searchToken || !wrapper.isConnected) return

            searchResults = found
            void loadArtistImages(found, () => renderChoices(false))
            message.textContent = choices(found).length ? '' : t('Никого не нашлось. Попробуй другое имя или очисти поле: появятся подсказки.')
            renderChoices(true)
        } catch {
            if (token !== searchToken || !wrapper.isConnected) return

            message.textContent = t('Поиск сейчас недоступен. Очисти поле, чтобы выбрать из подсказок.')
        }
    }

    // Подсказки (без ввода) прячутся, пока в поле поиска что-то введено, и возвращаются, когда поле очищено.
    const syncSuggestionsVisibility = (): void => {
        const typing = Boolean(input.value.trim())

        suggestionHolder.classList.toggle('is-collapsed', typing)
        if (typing) suggestionInner.setAttribute('inert', '')
        else suggestionInner.removeAttribute('inert')
    }

    // Результаты приходят сами, через секунду после последнего введённого символа; Enter и «Найти» ищут сразу.
    input.addEventListener('input', () => {
        window.clearTimeout(searchTimer)
        syncSuggestionsVisibility()

        if (!input.value.trim()) {
            void runSearch()

            return
        }

        searchTimer = window.setTimeout(() => void runSearch(), SEARCH_DELAY_MS)
    })
    input.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') void runSearch()
    })
    searchRow.append(input, createButton(t('Найти'), () => void runSearch(), 'hs-as-find'))
    // Сверху поле поиска, под ним результаты, ниже подсказки.
    suggestionInner.appendChild(suggestionBox)
    suggestionHolder.appendChild(suggestionInner)
    add.body.append(searchRow, results, message, suggestionHolder)
    addInner.appendChild(add.root)
    addHolder.appendChild(addInner)

    // Действия: кнопки создаются один раз, меняются только подписи, доступность и видимость (плавно)
    const actions = document.createElement('div')
    const note = document.createElement('div')
    const startButton = createButton('Запустить поток', () => {
        const status = getStreamState().status

        if (status === 'idle') void startStream()
        else if (status === 'active') stopStream()
    }, 'hokensync-edit-text-btn')
    const playlistButton = createButton('Добавить в плейлист', () => void createArtistsPlaylist().then(() => refreshPlaylists()), '')
    const cancelButton = createButton('Отмена', () => {
        if (getStreamState().playlistBusy) stopPlaylist()
        else stopStream()
    }, '')
    const playlistSlot = slot(playlistButton)
    const cancelSlot = slot(cancelButton)

    actions.className = 'hs-as-actions'
    note.className = 'hs-as-hint'
    actions.append(startButton, playlistSlot.root, cancelSlot.root)

    let firstRender = true

    const render = (): void => {
        const state = getStreamState()
        const idle = state.status === 'idle'

        // Выбранные: добавление и удаление плавные
        syncChips(
            picked.body,
            pickedChips,
            state.artists.map((artist) => ({
                id: artist.id,
                label: `${artist.name}${idle ? '  ✕' : ''}`,
                onClick: () => removeStreamArtist(artist.id),
                className: 'is-picked',
                title: t('Убрать исполнителя'),
                avatar: true,
                image: artist.image ?? cachedArtistImage(artist.id),
            })),
            !firstRender,
        )

        // Аватарки выбранных, у которых картинки ещё нет (например, сохранённый поток): догружаем и перерисовываем.
        void loadArtistImages(state.artists, render)
        pickedHint.hidden = state.artists.length > 0

        // Порядок: ползунок переезжает, пояснение сменяется плавно
        switcher.dataset.mode = state.mode

        for (const [mode, button] of modeButtons) {
            button.setAttribute('aria-pressed', String(state.mode === mode))
            button.setAttribute('aria-disabled', String(!idle))
        }

        // Добавление
        addHolder.classList.toggle('is-collapsed', !idle)
        if (idle) addInner.removeAttribute('inert')
        else addInner.setAttribute('inert', '')
        renderChoices(!firstRender)
        syncSuggestionsVisibility()

        // Действия
        const loading = state.status === 'loading'

        setLabel(startButton, t(loading ? 'Собираю песни…' : state.status === 'active' ? 'Остановить поток' : 'Запустить поток'))
        startButton.disabled = idle ? state.artists.length < 2 || state.playlistBusy : loading
        setLabel(playlistButton, state.playlistBusy ? t('Добавляю {done} из {total}…', { done: state.playlistDone, total: state.playlistTotal }) : t('Добавить в плейлист'))
        playlistButton.disabled = !state.artists.length || state.playlistBusy
        playlistSlot.setShown(idle)
        cancelSlot.setShown(state.playlistBusy || loading)

        note.hidden = state.status !== 'active' && !state.playlistBusy

        if (state.playlistBusy) note.textContent = t('Идёт добавление песен в плейлист…')

        if (state.status === 'active') {
            note.textContent = state.manual
                ? t('Поток идёт. В очереди были чужие песни, поэтому следующая песня включается за секунду-две до конца текущей.')
                : t('Поток идёт: следующие песни поставлены в очередь.')
        }

        firstRender = false
    }

    // Плейлист: выбор из плейлистов аккаунта (свой список в стиле панели) или новый. Нужен токен Яндекс Музыки: он хранится только
    // на этом компьютере. Все смены состояния (подключено или нет, список открыт или закрыт, сообщения) плавные: блоки сворачиваются fold().
    const playlistBox = section(t('Плейлист'))
    const picker = document.createElement('button')
    const pickerList = document.createElement('div')
    const newName = document.createElement('input')
    const accessCard = document.createElement('div')
    const accessText = document.createElement('div')
    const connectCard = document.createElement('div')
    const tokenInput = document.createElement('input')
    const playlistMessage = document.createElement('div')
    let playlistChoices: PlaylistChoice[] = []
    let loadId = 0

    playlistBox.body.classList.add('hs-as-stack')
    picker.type = 'button'
    picker.className = 'hs-as-picker'
    pickerList.className = 'hs-as-picklist'
    newName.type = 'text'
    newName.className = 'hs-as-input'
    newName.placeholder = t('Название нового плейлиста')
    newName.value = getPlaylistName()
    newName.addEventListener('input', () => setPlaylistName(newName.value))
    tokenInput.type = 'password'
    tokenInput.className = 'hs-as-input'
    tokenInput.autocomplete = 'off'
    tokenInput.placeholder = t('Токен Яндекс Музыки')
    playlistMessage.className = 'hs-as-status'

    const listFold = fold(pickerList, false)
    const nameFold = fold(newName, false)
    const statusFold = fold(playlistMessage, false)
    const manualHelp = document.createElement('div')
    const manualBody = document.createElement('div')

    manualHelp.className = 'hs-as-hint'
    manualHelp.textContent = t('Ctrl+Shift+I → Network → любой запрос к api.music.yandex.net → authorization → правый клик → Copy value. Затем нажми «Вставить из буфера» или вставь токен сюда.')
    manualBody.className = 'hs-as-manual-body'
    manualBody.append(manualHelp, tokenInput)

    const manualFold = fold(manualBody, false)
    const manualToggle = document.createElement('button')

    manualToggle.type = 'button'
    manualToggle.className = 'hs-as-link'
    manualToggle.textContent = t('Как взять токен вручную')
    manualToggle.setAttribute('aria-expanded', 'false')
    manualToggle.addEventListener('click', () => {
        const open = manualFold.root.classList.contains('is-collapsed')

        manualFold.setOpen(open)
        manualToggle.setAttribute('aria-expanded', String(open))
    })

    // Подключено: статус и «Забыть токен»
    const accessDot = document.createElement('span')

    accessDot.className = 'hs-as-access-dot'
    accessText.className = 'hs-as-access-text'
    accessText.textContent = t('Доступ к Яндекс Музыке подключён')
    accessCard.className = 'hs-as-access'
    accessCard.append(
        accessDot,
        accessText,
        createButton('Забыть токен', () => {
            setStoredToken('')
            playlistChoices = []
            void refreshPlaylists()
        }, 'hs-as-ghost'),
    )

    const connectedBox = document.createElement('div')

    connectedBox.className = 'hs-as-pad'
    connectedBox.append(picker, listFold.root, nameFold.root, accessCard)

    const connectedFold = fold(connectedBox, false)

    // Не подключено: понятный путь в два шага
    const connectTitle = document.createElement('div')
    const connectText = document.createElement('div')
    const connectActions = document.createElement('div')

    connectTitle.className = 'hs-as-connect-title'
    connectTitle.textContent = t('Подключение к Яндекс Музыке')
    connectText.className = 'hs-as-hint'
    connectText.textContent = t('Чтобы добавлять песни в плейлисты, аддону нужен доступ к твоему аккаунту. Токен хранится только на этом компьютере и отправляется только в Яндекс Музыку.')
    connectActions.className = 'hs-as-connect-actions'
    connectCard.className = 'hs-as-connect'

    const connectFold = fold(connectCard, true)

    const setStatus = (text: string, busy = false): void => {
        playlistMessage.textContent = text
        playlistMessage.classList.toggle('is-busy', busy)
        statusFold.setOpen(Boolean(text))
    }

    const applyView = (connected: boolean): void => {
        connectedFold.setOpen(connected)
        connectFold.setOpen(!connected)
        nameFold.setOpen(connected && getPlaylistKind() === null)

        if (!connected) {
            listFold.setOpen(false)
            picker.setAttribute('aria-expanded', 'false')
        }
    }

    const renderPicker = (): void => {
        const kind = getPlaylistKind()
        const current = playlistChoices.find((item) => item.kind === kind)
        const label = document.createElement('span')

        label.textContent = current ? current.title : t('+ Новый плейлист')
        picker.replaceChildren(label)
        pickerList.replaceChildren(
            ...[{ kind: null, title: t('+ Новый плейлист'), trackCount: null }, ...playlistChoices].map((item) => {
                const row = document.createElement('button')

                row.type = 'button'
                row.className = `hs-as-pickitem${item.kind === kind ? ' is-selected' : ''}`

                const name = document.createElement('span')

                name.textContent = item.title
                row.appendChild(name)

                if (item.trackCount !== null) {
                    const count = document.createElement('span')

                    count.className = 'hs-as-pickcount'
                    count.textContent = String(item.trackCount)
                    row.appendChild(count)
                }

                row.addEventListener('click', () => {
                    setPlaylistKind(item.kind)
                    listFold.setOpen(false)
                    picker.setAttribute('aria-expanded', 'false')
                    renderPicker()
                    nameFold.setOpen(item.kind === null)
                })

                return row
            }),
        )
    }

    const refreshPlaylists = async (): Promise<void> => {
        const current = (loadId += 1)
        const connected = await hasAccess()

        if (current !== loadId) return

        applyView(connected)

        if (!connected) {
            setStatus('')
            return
        }

        picker.disabled = true
        setStatus(t('Загружаю плейлисты…'), true)

        try {
            const list = await listPlaylists()

            if (current !== loadId) return

            playlistChoices = list

            if (getPlaylistKind() !== null && !list.some((item) => item.kind === getPlaylistKind())) setPlaylistKind(null)

            renderPicker()
            applyView(true)
            setStatus('')
        } catch (error) {
            if (current !== loadId) return

            const text = error instanceof Error ? error.message : String(error)

            // Яндекс не принял токен: забываем его и снова показываем подключение
            if (text === t('Яндекс не принял токен: вставь свежий')) {
                setStoredToken('')
                applyView(false)
            }

            setStatus(text)
        } finally {
            if (current === loadId) picker.disabled = false
        }
    }

    const useToken = (token: string): void => {
        setStoredToken(token)
        tokenInput.value = ''
        void refreshPlaylists()
    }

    picker.addEventListener('click', () => {
        const open = listFold.root.classList.contains('is-collapsed')

        listFold.setOpen(open)
        picker.setAttribute('aria-expanded', String(open))
    })
    tokenInput.addEventListener('paste', (event) => {
        const text = event.clipboardData?.getData('text') ?? ''

        event.preventDefault()
        useToken(extractToken(text) ?? text.trim())
    })
    tokenInput.addEventListener('change', () => {
        if (tokenInput.value.trim()) useToken(extractToken(tokenInput.value) ?? tokenInput.value.trim())
    })
    connectActions.append(
        createButton('Подключить автоматически', () => {
            setStatus(t('Ищу токен…'), true)
            void connectAutomatically().then((found) => {
                if (found) void refreshPlaylists()
                else {
                    setStatus(t('Автоматически токен найти не удалось: скопируй заголовок authorization (правый клик → Copy value) и нажми «Вставить из буфера».'))
                    manualFold.setOpen(true)
                    manualToggle.setAttribute('aria-expanded', 'true')
                }
            })
        }, 'hokensync-edit-text-btn'),
        createButton('Вставить из буфера', () => {
            void navigator.clipboard
                .readText()
                .then((text) => {
                    const token = extractToken(text)

                    if (token) useToken(token)
                    else setStatus(t('В буфере не нашёлся токен.'))
                })
                .catch(() => {
                    setStatus(t('Буфер обмена недоступен: вставь токен в поле (Ctrl+V).'))
                    manualFold.setOpen(true)
                    manualToggle.setAttribute('aria-expanded', 'true')
                })
        }, ''),
    )
    connectCard.append(connectTitle, connectText, connectActions, manualToggle, manualFold.root)
    playlistBox.body.append(connectedFold.root, connectFold.root, statusFold.root)
    void refreshPlaylists()

    form.append(picked.root, modes.root, addHolder, playlistBox.root, actions, note)
    wrapper.append(form)
    parent.appendChild(wrapper)
    render()

    void suggestions().then((list) => {
        if (!wrapper.isConnected) return

        suggestionList = list
        renderChoices(true)
        void loadArtistImages(list, () => renderChoices(false))
    })

    // Форма обновляется вместе с состоянием потока, пока она на виду.
    const unsubscribe = onStreamChange(() => {
        if (!wrapper.isConnected) {
            unsubscribe()

            return
        }

        render()
    })

    return () => {
        window.clearTimeout(searchTimer)
        searchToken += 1
        unsubscribe()
        wrapper.remove()
    }
}
