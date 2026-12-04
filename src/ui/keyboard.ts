import { isPlaying, pause, togglePlayPause } from '../pulsesync'
import { skipBackward, skipForward } from '../sync'
import { startSeek, stopSeek } from './seek'
import { closeChoiceMenu, isChoiceMenuOpen, pickChoiceByNumber } from './choice-menu'
import { clearPreviewTimers, uiState } from './state'
import {
    adjustReviewTime,
    acceptReviewLine,
    discardReviewChanges,
    goToPreviousReviewLine,
    startReviewPreview,
    stopReviewPreview,
} from './review-screen'
import { markBreakAtCurrentTime } from './break-screen'
import { markBreakDuringSync, markCurrentLine, retakeCurrentSyncLine } from './sync-screen'
import { renderResyncList } from './resync-screen'
import { handleWordSyncKey } from './word-sync-screen'
import { getHokenSettings, matchesHotkey } from '../hoken-settings'

function closeDeleteConfirm(): void {
    uiState.deleteConfirmElement?.remove()
    uiState.deleteConfirmElement = null
    uiState.deleteConfirmOpen = false
}

export function handleKeyUp(event: KeyboardEvent): void {
    if (event.code === 'ArrowLeft' || event.code === 'ArrowRight') stopSeek()
}

export function handleKeyDown(event: KeyboardEvent): boolean {
    if (!uiState.overlay) return false

    // Печать в поле правки строки: никакие горячие клавиши экранов не срабатывают.
    const target = event.target

    if (target instanceof HTMLInputElement && target.classList.contains('hokensync-line-input')) {
        return false
    }

    if (event.key === 'Escape' && closeChoiceMenu()) {
        event.preventDefault()
        event.stopImmediatePropagation()
        return true
    }

    // Меню выбора открыто: цифры выбирают пункт и не попадают в текст.
    if (isChoiceMenuOpen() && /^(Digit|Numpad)[0-9]$/.test(event.code)) {
        event.preventDefault()
        event.stopImmediatePropagation()
        pickChoiceByNumber(Number(event.code.slice(-1)))
        return true
    }

    if (uiState.deleteConfirmOpen) {
        event.preventDefault()
        event.stopImmediatePropagation()

        if (event.key === 'Escape') {
            closeDeleteConfirm()
        }

        return true
    }

    // Горячая клавиша из настроек (по умолчанию Alt + S): открыть меню «Метка» в редакторе текста.
    if (
        matchesHotkey(event, getHokenSettings().hotkeyLabelMenu) &&
        uiState.currentMode === 'text'
    ) {
        const tagButton = document.querySelector<HTMLButtonElement>('.hokensync-tag-btn')

        if (tagButton) {
            event.preventDefault()
            event.stopImmediatePropagation()
            tagButton.click()
            return true
        }
    }

    if (
        event.key === 'Escape' &&
        uiState.currentMode === 'text' &&
        document.activeElement instanceof HTMLTextAreaElement
    ) {
        return false
    }

    if (event.key === 'Escape') {
        event.preventDefault()
        event.stopImmediatePropagation()

        if (uiState.currentMode === 'resync-review') {
            clearPreviewTimers()
            if (isPlaying()) pause()
            uiState.playbackControlActive = false
            discardReviewChanges()
            renderResyncList()
            return true
        }

        if (
            uiState.currentMode === 'resync-break' ||
            uiState.currentMode === 'review-break'
        ) {
            clearPreviewTimers()
            if (isPlaying()) pause()

            if (uiState.currentMode === 'review-break') {
                uiState.navigation.showReviewScreen(false, true)
            } else {
                renderResyncList()
            }

            return true
        }

        if (uiState.currentMode === 'word-sync') {
            // Строки сохраняются по мере разметки, поэтому выход ничего не теряет.
            if (isPlaying()) pause()
            uiState.playbackControlActive = false
            uiState.navigation.showTextEditor()
            return true
        }

        uiState.navigation.closeEditor()
        return true
    }

    if (uiState.currentMode === 'word-sync' && handleWordSyncKey(event)) {
        event.preventDefault()
        event.stopImmediatePropagation()

        return true
    }

    if (uiState.currentMode === 'sync') {
        if (event.key === 'Enter') {
            event.preventDefault()
            event.stopImmediatePropagation()
            markCurrentLine()
            return true
        }

        if (event.code === 'Space') {
            event.preventDefault()
            event.stopImmediatePropagation()
            togglePlayPause()
            return true
        }

        if (event.code === 'KeyB') {
            event.preventDefault()
            event.stopImmediatePropagation()
            markBreakDuringSync()
            return true
        }

        if (event.code === 'ArrowLeft' || event.code === 'ArrowRight') {
            event.preventDefault()
            event.stopImmediatePropagation()

            // Нажатие: сдвиг на 3 с. Если клавишу держат, перемотка ускоряется (см. seek.ts).
            if (!event.repeat) startSeek(event.code === 'ArrowLeft' ? -1 : 1)

            return true
        }

        if (event.key === 'Backspace') {
            event.preventDefault()
            event.stopImmediatePropagation()
            retakeCurrentSyncLine()
            return true
        }
    }

    if (uiState.currentMode === 'resync-break' || uiState.currentMode === 'review-break') {
        if (event.key === 'Enter') {
            event.preventDefault()
            event.stopImmediatePropagation()
            markBreakAtCurrentTime()
            return true
        }

        if (event.code === 'ArrowLeft' || event.code === 'ArrowRight') {
            event.preventDefault()
            event.stopImmediatePropagation()

            const step = getHokenSettings().seekStepBreak

            if (event.code === 'ArrowLeft') skipBackward(step)
            else skipForward(step)

            return true
        }

        if (event.code === 'Space') {
            event.preventDefault()
            event.stopImmediatePropagation()

            const repeatButton = document.getElementById('hokensync-repeat-btn') as HTMLButtonElement | null
            repeatButton?.click()
            return true
        }

        if (event.key === 'Backspace') {
            event.preventDefault()
            event.stopImmediatePropagation()

            clearPreviewTimers()
            if (isPlaying()) pause()

            if (uiState.currentMode === 'review-break') {
                uiState.navigation.showReviewScreen(false, true)
            } else {
                renderResyncList()
            }

            return true
        }
    }

    if (uiState.currentMode === 'review' || uiState.currentMode === 'resync-review') {
        if (event.code === 'ArrowLeft' || event.code === 'ArrowRight') {
            event.preventDefault()
            event.stopImmediatePropagation()

            const isResync = uiState.currentMode === 'resync-review'
            const amount = event.shiftKey ? 0.05 : 0.10
            const delta = event.code === 'ArrowLeft' ? -amount : amount

            adjustReviewTime(delta, isResync)
            return true
        }

        if (event.key === 'Enter') {
            event.preventDefault()
            event.stopImmediatePropagation()
            acceptReviewLine()
            return true
        }

        if (event.code === 'Space') {
            event.preventDefault()
            event.stopImmediatePropagation()

            if (uiState.previewPlaying) {
                stopReviewPreview()
            }

            window.setTimeout(() => startReviewPreview(), 50)
            return true
        }

        if (event.key === 'Backspace') {
            event.preventDefault()
            event.stopImmediatePropagation()
            goToPreviousReviewLine()
            return true
        }
    }

    return false
}
