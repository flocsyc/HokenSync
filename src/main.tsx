import { defineAddon } from '@pulsesync/addon-sdk'

import addonConfig from '../addon.config.mjs'
import { settings } from './settings'
import { dlog, derror } from './log'
import { closeEditor, handleKeyDown, handleKeyUp, openUi } from './ui/ui'
import { installPlayerButton } from './ui/player-button'
import { disposeStreamPanel, toggleStreamPanel } from './ui/stream-panel'
import { startQueueHover } from './ui/queue-hover'
import { stopSeek } from './ui/seek'
import { initLyricsCache } from './lyrics-cache'
import { scheduleHealthCheck } from './yandex/health-check'
import { startSearchLimitBanner, showToast } from './ui/toast'
import { restoreRepeatAfterUnexpectedClose } from './ui/track-guard'
import { getHokenSettings, hotkeyKeys, initSettings, matchesHotkey } from './hoken-settings'
import { onStorageError, onStorageWarning } from './storage'
import { t } from './i18n'
import { startCoverBackground } from './cover-background'
import { startParallax } from './parallax'
import { startBeatShake } from './beat-shake'
import { startDeviceMenu } from './device-menu'
import { startVersionBadge } from './ui/version-badge'
import { startYandexWindows } from './ym-windows'
import { installLyricsButtonHook } from './ui/lyrics-button-hook'
import { bindHostApi } from './pulsesync'
import { startStreamResume } from './artist-stream'
import { startStopAfterTrack } from './stop-after-track'
import { installExportCommand } from './export-lyrics'

// Точка входа аддона, как в шаблоне PulseSync: src/main.tsx + defineAddon.
// Кнопка HokenSync в панели плеера ставится вручную (installPlayerButton), а не через слот playerBarButton:
// слот SDK принимает только встроенные иконки Яндекс Музыки, а у HokenSync своя анимированная иконка
// и вторая кнопка в полноэкранном плеере, для которой слота нет.
export default defineAddon({
    id: addonConfig.id,
    name: addonConfig.name,
    settings,
    start(api) {
        // Сначала подключаем API PulseSync: от него зависят настройки и плеер.
        bindHostApi(api)

        const stop = start()

        return () => {
            stop()
            bindHostApi(null)
        }
    },
})

function start(): () => void {
    dlog('[HokenSync] Запущен')

    // Надпись с версией — первой, до всего остального: она должна быть видна сразу при запуске Яндекс Музыки.
    const stopVersionBadge = startVersionBadge(addonConfig.version)

    const stopSettings = initSettings()
    const stopStopAfterTrack = startStopAfterTrack()
    const stopStreamResume = startStreamResume()
    const stopExportCommand = installExportCommand()

    // Запись в localStorage не удалась (обычно хранилище переполнено): говорим об этом сразу,
    // а не молча теряем текст. Одно уведомление на серию ошибок.
    let lastStorageErrorAt = 0

    const stopStorageErrors = onStorageError(() => {
        const now = Date.now()

        if (now - lastStorageErrorAt < 5000) return

        lastStorageErrorAt = now
        showToast('Не удалось сохранить', 'error', 'Хранилище приложения переполнено или недоступно. Сделай резервную копию и удали ненужные тексты.')
    })

    // Хранилище заполнено больше чем на 85%: предупреждаем один раз за запуск, пока тексты ещё сохраняются.
    const stopStorageWarning = onStorageWarning((share) => {
        showToast(
            'Хранилище почти заполнено',
            'warning',
            t('Занято {n}%. Сделай резервную копию в «Мои тексты» и удали ненужные тексты, иначе новые перестанут сохраняться.', { n: Math.round(share * 100) }),
        )
    })

    void initLyricsCache()
        .then(() => {
            dlog('[HokenSync] Локальный кэш текстов инициализирован')
        })
        .catch((error) => {
            derror('[HokenSync] Не удалось открыть локальный кэш текстов:', error)
        })

    const onKeyDown = (event: KeyboardEvent): void => {
        if (matchesHotkey(event, getHokenSettings().hotkeyOpen)) {
            event.preventDefault()
            openUi()
            return
        }

        if (matchesHotkey(event, getHokenSettings().hotkeyStream)) {
            event.preventDefault()
            toggleStreamPanel()
            return
        }

        handleKeyDown(event)
    }

    window.addEventListener('keydown', onKeyDown, true)
    window.addEventListener('keyup', handleKeyUp, true)
    window.addEventListener('blur', stopSeek)

    const stopPlayerButton = installPlayerButton(openUi)
    const stopQueueHover = startQueueHover(toggleStreamPanel)
    const stopHealthCheck = scheduleHealthCheck()
    const stopLimitBanner = startSearchLimitBanner()
    const stopRepeatRestore = restoreRepeatAfterUnexpectedClose()

    const stopCoverBackground = startCoverBackground()
    const stopParallax = startParallax()
    const stopBeatShake = startBeatShake()
    const stopYandexWindows = startYandexWindows()
    const stopDeviceMenu = startDeviceMenu()
    const stopLyricsButtonHook = installLyricsButtonHook()

    dlog(`[HokenSync] ${hotkeyKeys(getHokenSettings().hotkeyOpen).join(' + ')} — открыть HokenSync`)
    dlog(`[HokenSync] ${hotkeyKeys(getHokenSettings().hotkeyStream).join(' + ')} — поток исполнителей`)

    // Аддон выключили без перезапуска: убираем всё, что поставили (окно, кнопку, подписки, таймеры, атрибуты).
    return () => {
        // Окно HokenSync открыто: закрываем его так же, как кнопкой «Закрыть» (вернётся положение и состояние музыки).
        closeEditor()
        disposeStreamPanel()
        stopQueueHover()
        stopPlayerButton()
        stopHealthCheck()
        stopLimitBanner()
        stopRepeatRestore()
        stopStorageErrors()
        stopStorageWarning()
        stopCoverBackground()
        stopParallax()
        stopBeatShake()
        stopYandexWindows()
        stopDeviceMenu()
        stopVersionBadge()
        stopLyricsButtonHook()
        window.removeEventListener('keydown', onKeyDown, true)
        window.removeEventListener('keyup', handleKeyUp, true)
        window.removeEventListener('blur', stopSeek)
        stopSeek()
        stopSettings()
        stopStopAfterTrack()
        stopStreamResume()
        stopExportCommand()
    }
}
