import { t } from '../i18n'
import { formatTime } from '../lyrics'
import { getProgressSeconds, isPlaying, pause, play, setProgress } from '../pulsesync'
import {
    getBreakAfterLineIndex,
    getBreakRange,
    getPreviousTextLineIndex,
    setBreakAfterLine,
    skipBackward,
    skipForward,
    trackJustRestarted,
} from '../sync'
import { createButton, setContent, setStatus } from './common'
import { uiState } from './state'
import { showToast } from './toast'
import { saveCurrentLyrics, saveCurrentDraft } from './editor'
import { clearPreviewTimers } from './state'
import { getHokenSettings } from '../hoken-settings'

export function startBreakForLine(
    index: number,
    returnMode: 'review' | 'resync',
): void {
    if (!uiState.currentTrack || !uiState.syncLines[index] || uiState.syncLines[index].isBreak) return

    const range = getBreakRange(
        uiState.syncLines,
        index,
        uiState.currentTrack.duration,
    )

    if (!range) return

    uiState.reviewIndex = index
    clearPreviewTimers()

    if (isPlaying()) pause()

    uiState.playbackControlActive = true
    uiState.currentMode = returnMode === 'review' ? 'review-break' : 'resync-break'

    renderBreakMarkerScreen(returnMode, range.min, range.max)

    const durationSec = range.max - range.min
    const runId = uiState.previewRunId

    uiState.breakStartTimer = window.setTimeout(() => {
        uiState.breakStartTimer = null

        if (runId !== uiState.previewRunId) return

        setProgress(range.min)
        play()

        if (durationSec > 0) {
            uiState.breakStopTimer = window.setTimeout(() => {
                uiState.breakStopTimer = null

                if (runId !== uiState.previewRunId) return

                if (isPlaying()) pause()
                updateBreakMarkerClock()
            }, durationSec * 1000)
        }
    }, 50)
}

export function renderBreakMarkerScreen(
    returnMode: 'resync' | 'review' = 'resync',
    minTime?: number,
    maxTime?: number,
): void {
    if (!uiState.content || !uiState.currentTrack) return

    uiState.currentMode = returnMode === 'review' ? 'review-break' : 'resync-break'
    setContent()

    const status = setStatus(
        'Поставь метку в момент, когда начинается проигрыш. До следующей строки текст подсвечиваться не будет.',
    )

    const time = document.createElement('div')
    time.id = 'hokensync-break-current-time'
    time.textContent = formatTime(getProgressSeconds() ?? 0)

    const hint = document.createElement('div')
    hint.id = 'hokensync-break-hint'
    const breakStep = getHokenSettings().seekStepBreak

    hint.textContent = returnMode === 'review'
        ? t('Enter – установить проигрыш после строки | Space – повторить/стоп | ← / → ±{n} с | ESC – назад', { n: breakStep })
        : t('Enter – установить проигрыш | Space – повторить/стоп | ← / → ±{n} с | ESC – назад', { n: breakStep })

    const buttons = document.createElement('div')
    buttons.id = 'hokensync-buttons'

    const repeatBtn = createButton(
        isPlaying() ? '⏹ Стоп' : '▶ Повторить',
        () => {
            if (isPlaying()) {
                clearPreviewTimers()
                pause()
                repeatBtn.textContent = t('▶ Повторить')
                updateBreakMarkerClock()
            } else {
                startBreakForLine(uiState.reviewIndex, returnMode)
            }
        },
    )
    repeatBtn.id = 'hokensync-repeat-btn'

    buttons.appendChild(repeatBtn)
    buttons.appendChild(createButton(`−${breakStep} ${t('с')}`, () => skipBackward(breakStep)))
    buttons.appendChild(createButton(`+${breakStep} ${t('с')}`, () => skipForward(breakStep)))
    buttons.appendChild(createButton(
        '♫ Поставить проигрыш',
        () => markBreakAtCurrentTime(minTime, maxTime),
        'primary',
    ))
    buttons.appendChild(createButton(
        'Назад',
        () => {
            clearPreviewTimers()
            if (isPlaying()) pause()

            if (returnMode === 'review') {
                uiState.navigation.showReviewScreen(false, true)
            } else {
                uiState.navigation.showResyncList()
            }
        },
        'ml-auto',
    ))

    uiState.content.appendChild(status)
    uiState.content.appendChild(time)
    uiState.content.appendChild(hint)
    uiState.content.appendChild(buttons)

    updateBreakMarkerClock()
}

export function updateBreakMarkerClock(): void {
    if (uiState.breakClockFrame) {
        window.cancelAnimationFrame(uiState.breakClockFrame)
    }

    let lastPosition: number | null = null

    const update = () => {
        if (uiState.currentMode !== 'resync-break' && uiState.currentMode !== 'review-break') {
            uiState.breakClockFrame = 0
            return
        }

        const position = getProgressSeconds()

        // Трек дошёл до конца и из-за повтора начался заново: ставим на паузу.
        if (trackJustRestarted(lastPosition, position, uiState.currentTrack?.duration) && isPlaying()) {
            pause()
        }

        lastPosition = position

        const time = document.getElementById('hokensync-break-current-time')
        if (time) time.textContent = formatTime(getProgressSeconds() ?? 0)

        const repeatBtn = document.getElementById('hokensync-repeat-btn') as HTMLButtonElement | null
        if (repeatBtn) {
            const expectedText = t(isPlaying() ? '⏹ Стоп' : '▶ Повторить')
            if (repeatBtn.textContent !== expectedText) repeatBtn.textContent = expectedText
        }

        uiState.breakClockFrame = window.requestAnimationFrame(update)
    }

    uiState.breakClockFrame = window.requestAnimationFrame(update)
}

export function markBreakAtCurrentTime(minTime?: number, maxTime?: number): void {
    if (
        (uiState.currentMode !== 'resync-break' && uiState.currentMode !== 'review-break') ||
        !uiState.currentTrack
    ) {
        return
    }

    const position = getProgressSeconds()
    if (position === null) return

    const status = document.getElementById('hokensync-status')

    if (typeof minTime === 'number' && position <= minTime) {
        if (status) {
            status.textContent = t('Сначала дождись окончания этой строки.')
            status.className = 'hokensync-status-error'
        }
        return
    }

    if (typeof maxTime === 'number' && Number.isFinite(maxTime) && position >= maxTime) {
        if (status) {
            status.textContent = t('Момент проигрыша должен быть до следующей строки.')
            status.className = 'hokensync-status-error'
        }
        return
    }

    const isReviewBreak = uiState.currentMode === 'review-break'

    if (isReviewBreak) {
        const range = getBreakRange(
            uiState.syncLines,
            uiState.reviewIndex,
            uiState.currentTrack.duration,
        )

        if (!range || position <= range.min || position >= range.max) {
            if (status) {
                status.textContent = t('Момент проигрыша должен находиться после этой строки и до следующей.')
                status.className = 'hokensync-status-error'
            }
            return
        }

        const hadBreak = getBreakAfterLineIndex(uiState.syncLines, uiState.reviewIndex) >= 0
        const breakIndex = setBreakAfterLine(uiState.syncLines, uiState.reviewIndex, position)

        if (breakIndex === null) return

        pause()
        uiState.syncIndex = uiState.syncLines.length
        saveCurrentDraft()

        showToast(
            hadBreak ? 'Проигрыш изменён' : 'Проигрыш добавлен',
            hadBreak ? 'info' : 'success',
            t('Начало: {time}', { time: formatTime(position) }),
        )

        if (uiState.breakClockFrame) {
            window.cancelAnimationFrame(uiState.breakClockFrame)
            uiState.breakClockFrame = 0
        }

        uiState.navigation.showReviewScreen(false, true)
        return
    }

    const targetIndex =
        uiState.reviewIndex < uiState.syncLines.length && !uiState.syncLines[uiState.reviewIndex]?.isBreak
            ? uiState.reviewIndex
            : getPreviousTextLineIndex(uiState.syncLines, uiState.reviewIndex + 1)

    const range = targetIndex >= 0
        ? getBreakRange(uiState.syncLines, targetIndex, uiState.currentTrack.duration)
        : null

    if (!range || position <= range.min || position >= range.max) {
        if (status) {
            status.textContent = t('Момент проигрыша должен находиться после выбранной строки и до следующей.')
            status.className = 'hokensync-status-error'
        }
        return
    }

    const hadBreak = getBreakAfterLineIndex(uiState.syncLines, targetIndex) >= 0
    const breakIndex = setBreakAfterLine(uiState.syncLines, targetIndex, position)

    if (breakIndex === null) return

    pause()
    uiState.reviewIndex = targetIndex
    const persisted = saveCurrentLyrics()

    if (persisted) showToast(
        hadBreak ? 'Проигрыш изменён' : 'Проигрыш добавлен',
        hadBreak ? 'info' : 'success',
        t('Начало: {time}', { time: formatTime(position) }),
    )

    if (uiState.breakClockFrame) {
        window.cancelAnimationFrame(uiState.breakClockFrame)
        uiState.breakClockFrame = 0
    }

    uiState.navigation.showResyncList()
}

