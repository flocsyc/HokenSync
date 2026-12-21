import { dlog, dwarn } from '../log'
import { showToast } from '../ui/toast'
import { hasPulseSyncApi } from '../pulsesync'
import { t } from '../i18n'

interface CheckResult {
    name: string
    ok: boolean
    critical: boolean
    hint: string
}

// Проверка, что всё, на что опирается аддон в Яндекс Музыке и PulseSync, на месте.
// После обновления приложения в консоли сразу видно, что именно перестало находиться.
// Пишем и читаем пробный ключ: так видно, что тексты действительно сохранятся.
function canUseStorage(): boolean {
    try {
        const key = 'hokensync.healthcheck'

        localStorage.setItem(key, '1')

        const ok = localStorage.getItem(key) === '1'

        localStorage.removeItem(key)

        return ok
    } catch {
        return false
    }
}

export function runHealthCheck(): CheckResult[] {
    const results: CheckResult[] = [
        {
            name: 'PulseSync API',
            ok: hasPulseSyncApi(),
            critical: true,
            hint: t('Не найден API PulseSync (трек, позиция, пауза).'),
        },
        {
            name: t('Панель плеера'),
            ok: Boolean(document.querySelector('[data-test-id="PLAYERBAR_DESKTOP"]')),
            critical: false,
            hint: t('Не найдена панель плеера: в ней ставится кнопка HokenSync и гасится кнопка текста.'),
        },
        {
            name: t('Кнопка очереди в панели плеера'),
            ok: Boolean(document.querySelector('[data-test-id="PLAYERBAR_DESKTOP_PLAY_QUEUE_BUTTON"]')),
            critical: false,
            hint: t('Не найдена кнопка очереди: рядом с ней ставится кнопка HokenSync в панели плеера.'),
        },
        {
            name: t('Кнопка текста в панели плеера'),
            ok: Boolean(document.querySelector('[data-test-id="PLAYERBAR_DESKTOP_SYNC_LYRICS_BUTTON"]')),
            critical: false,
            hint: t('Не найдена родная кнопка текста: по ней открывается страница текста HokenSync.'),
        },
        {
            name: t('Хранилище текстов'),
            ok: canUseStorage(),
            critical: false,
            hint: t('Хранилище приложения недоступно: тексты и настройки HokenSync не сохранятся.'),
        },
    ]

    return results
}

let reported = false

function report(results: CheckResult[]): boolean {
    const failed = results.filter((item) => !item.ok)

    if (!failed.length) {
        dlog('[HokenSync] Проверка совместимости: всё на месте.')
        return true
    }

    dwarn('[HokenSync] Проверка совместимости, не найдено:', failed.map((item) => `${item.name}: ${item.hint}`))

    const critical = failed.filter((item) => item.critical)

    if (critical.length && !reported) {
        reported = true
        showToast('HokenSync: часть функций недоступна', 'warning', critical[0].hint)
    }

    return false
}

// Стор появляется не сразу после запуска, поэтому проверяем через несколько секунд и повторяем один раз.
// Возвращает функцию отключения: отложенные проверки отменяются.
export function scheduleHealthCheck(): () => void {
    let second = 0

    const first = window.setTimeout(() => {
        if (report(runHealthCheck())) return

        second = window.setTimeout(() => report(runHealthCheck()), 25000)
    }, 8000)

    return () => {
        window.clearTimeout(first)
        window.clearTimeout(second)
    }
}
