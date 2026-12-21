import '../styles.css'
import { renderSavedLyricsList } from './saved-texts'
import { getCurrentTrack, getProgressSeconds, isPlaying, pause, play, setProgress } from '../pulsesync'
import { stopReviewPreview, startReviewPreview } from './review-screen'
import { clearPreviewTimers, uiState } from './state'
import { renderLyricsMenu } from './menu'
import { renderTextEditor, renderDoneScreen } from './editor'
import { renderSyncScreen, startSynchronization, returnToSyncEditing } from './sync-screen'
import { renderReviewScreen } from './review-screen'
import { renderResyncList, startSavedResync } from './resync-screen'
import { startBreakForLine } from './break-screen'
import { installSmoothWheel, revealScrollbar } from './common'
import { installTooltips } from './tooltip'
import { showToast } from './toast'
import { startTrackGuard, stopTrackGuard } from './track-guard'
import { ICONS } from './icons'
import { createHeader } from './header'
import { t } from '../i18n'
import { dwarn } from '../log'

const OVERLAY_ID = 'hokensync-overlay'

function configureNavigation(): void {
    uiState.navigation.closeEditor = closeEditor
    uiState.navigation.showLyricsMenu = () => {
        void renderLyricsMenu()
    }
    uiState.navigation.showSavedLyricsList = () => {
        renderSavedLyricsList()
    }
    uiState.navigation.showTextEditor = renderTextEditor
    uiState.navigation.showSyncScreen = renderSyncScreen
    uiState.navigation.showReviewScreen = (isResync = false, startPreview = false) => {
        renderReviewScreen(isResync)

        if (startPreview) {
            startReviewPreview()
        }
    }
    uiState.navigation.showResyncList = renderResyncList
    uiState.navigation.startSavedResync = startSavedResync
    uiState.navigation.showDoneScreen = renderDoneScreen
    uiState.navigation.startSynchronization = startSynchronization
    uiState.navigation.returnToSyncEditing = returnToSyncEditing
    uiState.navigation.startBreakForLine = startBreakForLine
}

function stopSyncAnimation(): void {
    if (uiState.syncAnimationFrame) {
        window.cancelAnimationFrame(uiState.syncAnimationFrame)
        uiState.syncAnimationFrame = 0
    }
}

function closeDeleteConfirm(): void {
    uiState.deleteConfirmElement?.remove()
    uiState.deleteConfirmElement = null
    uiState.deleteConfirmOpen = false
}

export function closeEditor(): void {
    const overlayElement = document.getElementById(OVERLAY_ID) as HTMLDivElement | null

    if (!overlayElement || overlayElement.dataset.closing === 'true') return

    overlayElement.dataset.closing = 'true'
    overlayElement.style.pointerEvents = 'none'

    const shouldRestorePlayback = uiState.playbackControlActive

    stopTrackGuard()

    stopSyncAnimation()
    clearPreviewTimers()

    if (
        uiState.currentMode === 'review' ||
        uiState.currentMode === 'resync-review' ||
        uiState.currentMode === 'review-break'
    ) {
        stopReviewPreview()
    } else {
        uiState.previewPlaying = false
    }

    if (shouldRestorePlayback) {
        setProgress(uiState.playbackPositionBeforeOpen)

        if (uiState.playbackWasPlayingBeforeOpen) {
            play()
        } else {
            pause()
        }
    }

    uiState.playbackControlActive = false
    uiState.previewPlaying = false
    closeDeleteConfirm()

    uiState.currentMode = 'text'
    uiState.syncLines = []
    uiState.sections = []
    uiState.syncIndex = 0
    uiState.reviewIndex = 0
    uiState.reviewReturnIndex = 0
    uiState.reviewReturnTimes = new WeakMap()
    uiState.playbackWasPlayingBeforeOpen = false
    uiState.playbackPositionBeforeOpen = 0

    overlayElement.classList.add('hokensync-closing')

    window.setTimeout(() => {
        overlayElement.remove()

        if (uiState.overlay === overlayElement) {
            uiState.overlay = null
            uiState.content = null
            uiState.currentTrack = null
        }
    }, 240)
}

function openShell(): void {
    if (!uiState.currentTrack) return

    uiState.overlay?.remove()

    const overlay = document.createElement('div')
    overlay.id = OVERLAY_ID
    uiState.overlay = overlay

    const windowElement = document.createElement('div')
    windowElement.id = 'hokensync-window'

    const closeButton = document.createElement('button')
    closeButton.className = 'hokensync-close'
    closeButton.type = 'button'
    closeButton.innerHTML = ICONS.close
    closeButton.setAttribute('aria-label', t('Закрыть'))
    closeButton.title = t('Закрыть')
    closeButton.addEventListener('click', closeEditor)

    const header = createHeader(uiState.currentTrack, closeButton)

    const content = document.createElement('div')
    content.id = 'hokensync-content'
    uiState.content = content

    content.addEventListener(
        'scroll',
        (event) => revealScrollbar(event.target),
        { capture: true, passive: true },
    )

    // Плавная прокрутка колесом для всех списков и полей окна.
    installSmoothWheel(content)

    // Общий фон под шапкой и содержимым.
    const background = document.createElement('div')
    background.className = 'hokensync-window-bg'
    background.setAttribute('aria-hidden', 'true')

    windowElement.appendChild(background)
    windowElement.appendChild(header)
    windowElement.appendChild(content)
    overlay.appendChild(windowElement)

    installTooltips(overlay)

    let backdropPointerDown = false

    overlay.addEventListener('pointerdown', (event) => {
        backdropPointerDown = event.target === overlay
    })

    overlay.addEventListener('pointerup', (event) => {
        if (event.target !== overlay) {
            backdropPointerDown = false
        }
    })

    overlay.addEventListener('pointercancel', () => {
        backdropPointerDown = false
    })

    overlay.addEventListener('click', (event) => {
        const shouldClose = event.target === overlay && backdropPointerDown
        backdropPointerDown = false

        if (shouldClose) closeEditor()
    })

    document.body.appendChild(overlay)
}

export function openUi(): void {
    const existingOverlay = document.getElementById(OVERLAY_ID)

    // Окно уже открыто: повторное нажатие не должно пересоздавать его и сбивать запомненное состояние музыки.
    if (existingOverlay && existingOverlay.dataset.closing !== 'true') return

    const track = getCurrentTrack()

    if (!track || !track.title) {
        dwarn('[HokenSync] Не удалось определить текущий трек.')
        showToast('Нет текущей песни', 'warning', 'Включи песню в плеере и открой HokenSync снова.')
        return
    }

    uiState.currentTrack = track
    uiState.playbackWasPlayingBeforeOpen = isPlaying()
    uiState.playbackPositionBeforeOpen = getProgressSeconds() ?? 0
    uiState.playbackControlActive = false
    uiState.previewPlaying = false

    openShell()
    startTrackGuard()
    void renderLyricsMenu()
}

export { handleKeyDown, handleKeyUp } from './keyboard'

configureNavigation()
