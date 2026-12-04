import type { WordLine } from '../lyricsfile'
import type { LyricsLine, SectionMark } from '../lyrics'
import type { CurrentTrack } from '../pulsesync'
import type { SavedLyrics } from '../storage'

export type UiMode =
    | 'text'
    | 'sync'
    | 'review'
    | 'review-break'
    | 'resync'
    | 'resync-review'
    | 'resync-break'
    | 'word-sync'
    | 'done'

export interface UiNavigation {
    showLyricsMenu: () => void
    showSavedLyricsList: () => void
    showTextEditor: () => void
    closeEditor: () => void
    showSyncScreen: () => void
    showReviewScreen: (isResync?: boolean, startPreview?: boolean) => void
    showResyncList: () => void
    startSavedResync: (saved: SavedLyrics) => void
    showDoneScreen: (lrc: string) => void
    startSynchronization: (lines: string[], sections?: SectionMark[]) => void
    returnToSyncEditing: () => void
    startBreakForLine: (index: number, returnMode: 'review' | 'resync') => void
}

export const uiState = {
    overlay: null as HTMLDivElement | null,
    content: null as HTMLDivElement | null,
    currentTrack: null as CurrentTrack | null,

    playbackWasPlayingBeforeOpen: false,
    playbackPositionBeforeOpen: 0,
    playbackControlActive: false,

    currentMode: 'text' as UiMode,

    // Редактор правит найденный текст (в кэше), а не собственный.
    editingFound: false,

    syncLines: [] as LyricsLine[],
    // Пословная разметка только что загруженного TTML: уходит в сохранение текста и сразу сбрасывается.
    importedWords: undefined as WordLine[] | undefined,
    sections: [] as SectionMark[],
    syncIndex: 0,
    reviewIndex: 0,
    reviewReturnIndex: 0,
    reviewReturnTimes: new WeakMap<LyricsLine, number | null>(),

    syncAnimationFrame: 0,
    previewWatchTimer: null as number | null,
    previewRunId: 0,
    previewPlaying: false,

    breakClockFrame: 0,
    breakStartTimer: null as number | null,
    breakStopTimer: null as number | null,

    deleteConfirmOpen: false,
    deleteConfirmElement: null as HTMLDivElement | null,

    toastContainer: null as HTMLDivElement | null,
    toastId: 0,

    lyricsMenuWatchTimer: null as number | null,

    navigation: {
        showLyricsMenu: () => {},
        showSavedLyricsList: () => {},
        showTextEditor: () => {},
        closeEditor: () => {},
        showSyncScreen: () => {},
        showReviewScreen: () => {},
        showResyncList: () => {},
        startSavedResync: () => {},
        showDoneScreen: () => {},
        startSynchronization: () => {},
        returnToSyncEditing: () => {},
        startBreakForLine: () => {},
    } as UiNavigation,
}

export function clearPreviewTimers(): void {
    uiState.previewRunId += 1

    if (uiState.breakClockFrame) {
        window.cancelAnimationFrame(uiState.breakClockFrame)
        uiState.breakClockFrame = 0
    }

    if (uiState.previewWatchTimer !== null) {
        window.clearTimeout(uiState.previewWatchTimer)
        uiState.previewWatchTimer = null
    }

    if (uiState.breakStartTimer !== null) {
        window.clearTimeout(uiState.breakStartTimer)
        uiState.breakStartTimer = null
    }

    if (uiState.breakStopTimer !== null) {
        window.clearTimeout(uiState.breakStopTimer)
        uiState.breakStopTimer = null
    }
}
