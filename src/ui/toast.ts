import { ICONS } from './icons'
import { uiState } from './state'
import { getSearchLimitUntil, onSearchLimitChange } from '../lyrics-search'
import { t } from '../i18n'

export type ToastType =
    | 'success'
    | 'error'
    | 'warning'
    | 'info'
    | 'delete'

const TYPE_ICONS: Record<ToastType, string> = {
    success: ICONS.check,
    error: ICONS.error,
    warning: ICONS.warning,
    info: ICONS.info,
    delete: ICONS.trash,
}

const LIFETIME_MS = 5000

// message — заголовок, description — пояснение (есть у каждого уведомления).
// Одно уведомление на экране: новое сразу заменяет прежнее, а не складывается в стопку.
const MAX_TOASTS = 1
const toastRemovers = new WeakMap<Element, () => void>()

export function showToast(
    message: string,
    type: ToastType = 'success',
    description = '',
): void {
    if (!uiState.toastContainer) {
        uiState.toastContainer = document.createElement('div')
        uiState.toastContainer.id = 'hokensync-toast-container'
        document.body.appendChild(uiState.toastContainer)
    }

    const toast = document.createElement('div')
    const icon = document.createElement('div')
    const body = document.createElement('div')
    const title = document.createElement('div')
    const text = document.createElement('div')
    const close = document.createElement('button')
    const progress = document.createElement('div')

    const id = ++uiState.toastId

    toast.className = `hokensync-toast hokensync-toast-${type}`
    toast.dataset.toastId = String(id)
    toast.setAttribute('role', type === 'error' || type === 'warning' ? 'alert' : 'status')

    icon.className = 'hokensync-toast-icon'
    icon.innerHTML = TYPE_ICONS[type]

    body.className = 'hokensync-toast-body'
    title.className = 'hokensync-toast-title'
    title.textContent = t(message)
    text.className = 'hokensync-toast-text'
    text.textContent = t(description)

    body.appendChild(title)
    if (description) body.appendChild(text)

    close.type = 'button'
    close.className = 'hokensync-toast-close'
    close.setAttribute('aria-label', t('Закрыть уведомление'))
    close.innerHTML = ICONS.close

    progress.className = 'hokensync-toast-progress'

    toast.appendChild(icon)
    toast.appendChild(body)
    toast.appendChild(close)
    toast.appendChild(progress)

    uiState.toastContainer.appendChild(toast)

    let timer = 0

    const removeToast = (): void => {
        if (toast.dataset.removing === 'true') {
            return
        }

        window.clearTimeout(timer)

        toast.dataset.removing = 'true'
        toast.classList.add('hokensync-toast-hiding')

        window.setTimeout(() => {
            toast.remove()

            if (
                uiState.toastContainer &&
                uiState.toastContainer.children.length === 0
            ) {
                uiState.toastContainer.remove()
                uiState.toastContainer = null
            }
        }, 220)
    }

    close.addEventListener('click', removeToast)
    toastRemovers.set(toast, removeToast)

    const visibleToasts = Array.from(toast.parentElement?.children ?? []).filter(
        (item) => (item as HTMLElement).dataset.removing !== 'true',
    )

    for (const extra of visibleToasts.slice(0, Math.max(0, visibleToasts.length - MAX_TOASTS))) toastRemovers.get(extra)?.()
    timer = window.setTimeout(removeToast, LIFETIME_MS)
}

// ============================================================
// Баннер сверху: одно уведомление-«остров» с обновляемым текстом.
// Нужен для долгих состояний (лимит запросов, сохранение файла), которые меняются на месте.
// ============================================================

export type BannerTone = 'warning' | 'success' | 'info'

export interface BannerOptions {
    title: string
    description?: string
    icon?: string
    tone?: BannerTone
    // 0..1: если задано, баннер закрашивается слева направо.
    progress?: number
    // Кнопка справа (например, отмена долгого действия). null убирает её.
    action?: { label: string; onClick: () => void } | null
}

export interface StatusBanner {
    update(patch: Partial<BannerOptions>): void
    // afterMs — через сколько убрать; повторный вызов с 0 убирает сразу.
    close(afterMs?: number): void
}

const BANNER_HIDE_MS = 300

let bannerContainer: HTMLElement | null = null

export function showBanner(options: BannerOptions): StatusBanner {
    if (!bannerContainer) {
        bannerContainer = document.createElement('div')
        bannerContainer.id = 'hokensync-banner-container'
        document.body.appendChild(bannerContainer)
    }

    const banner = document.createElement('div')
    const fill = document.createElement('div')
    const icon = document.createElement('div')
    const body = document.createElement('div')
    const title = document.createElement('div')
    const text = document.createElement('div')

    banner.className = 'hokensync-banner hokensync-banner-plain'
    banner.setAttribute('role', 'status')
    fill.className = 'hokensync-banner-fill'
    icon.className = 'hokensync-banner-icon'
    body.className = 'hokensync-banner-body'
    title.className = 'hokensync-banner-title'
    text.className = 'hokensync-banner-text'

    body.appendChild(title)
    body.appendChild(text)
    banner.appendChild(fill)
    banner.appendChild(icon)
    banner.appendChild(body)
    bannerContainer.appendChild(banner)

    // Необязательная кнопка справа: появляется, только когда задан action.
    const actionButton = document.createElement('button')
    let actionHandler: (() => void) | null = null

    actionButton.type = 'button'
    actionButton.className = 'hokensync-banner-action'
    actionButton.hidden = true
    Object.assign(actionButton.style, {
        marginLeft: '12px',
        padding: '6px 12px',
        flex: 'none',
        borderRadius: '10px',
        border: '1px solid rgba(255, 255, 255, 0.18)',
        background: 'rgba(255, 255, 255, 0.08)',
        color: '#ffffff',
        fontSize: '13px',
        cursor: 'pointer',
    })
    actionButton.addEventListener('click', () => actionHandler?.())
    banner.appendChild(actionButton)

    const apply = (patch: Partial<BannerOptions>): void => {
        if (patch.title !== undefined) title.textContent = t(patch.title)

        if (patch.description !== undefined) {
            text.textContent = t(patch.description)
            text.hidden = !patch.description
        }

        if (patch.icon !== undefined) icon.innerHTML = patch.icon
        if (patch.tone) banner.dataset.tone = patch.tone

        if (patch.action !== undefined) {
            actionHandler = patch.action ? patch.action.onClick : null
            actionButton.textContent = patch.action ? t(patch.action.label) : ''
            actionButton.hidden = !patch.action
        }

        if (patch.progress !== undefined) {
            banner.classList.remove('hokensync-banner-plain')
            banner.style.setProperty('--banner-progress', String(Math.min(1, Math.max(0, patch.progress))))
        }
    }

    // Заливка всегда стартует с нуля и доезжает до цели плавно, даже если цель известна сразу.
    apply({ tone: 'info', description: '', ...options, progress: options.progress === undefined ? undefined : 0 })

    if (options.progress !== undefined) {
        void banner.offsetWidth
        apply({ progress: options.progress })
    }

    let closed = false
    let closeTimer = 0

    const close = (afterMs = 0): void => {
        window.clearTimeout(closeTimer)

        if (closed) return

        if (afterMs > 0) {
            closeTimer = window.setTimeout(() => close(0), afterMs)
            return
        }

        closed = true
        banner.classList.add('hokensync-banner-hiding')

        window.setTimeout(() => {
            banner.remove()

            if (bannerContainer && bannerContainer.children.length === 0) {
                bannerContainer.remove()
                bannerContainer = null
            }
        }, BANNER_HIDE_MS)
    }

    return { update: apply, close }
}

// ------------------------------------------------------------
// Баннер лимита запросов LRCLIB: висит, пока лимит действует, и показывает обратный отсчёт.
// ------------------------------------------------------------

const LIMIT_LIFTED_SHOW_MS = 2000

let limitBanner: StatusBanner | null = null
let limitTimer = 0
let limitStarted = false

function stopLimitTimer(): void {
    window.clearTimeout(limitTimer)
    limitTimer = 0
}

function handleSearchLimit(until: number | null): void {
    stopLimitTimer()

    if (until === null) {
        // Нормальный ответ пришёл: ограничение снято. Показываем это коротко и убираем баннер.
        limitBanner?.update({
            title: 'Ограничение снято',
            description: 'Запросы к LRCLIB снова проходят.',
            icon: ICONS.check,
            tone: 'success',
        })
        limitBanner?.close(LIMIT_LIFTED_SHOW_MS)
        limitBanner = null
        return
    }

    if (!limitBanner) {
        limitBanner = showBanner({
            title: 'LRCLIB ограничил запросы',
            description: 'Поиск продолжится, как только сервер начнёт отвечать.',
            icon: ICONS.warning,
            tone: 'warning',
        })
    }

    // Если запросов больше не будет, баннер уберётся сам по истечении срока.
    limitTimer = window.setTimeout(() => {
        limitBanner?.close()
        limitBanner = null
    }, Math.max(0, until - Date.now()))
}

// Вызывается один раз при запуске аддона. Возвращает функцию отключения: подписка снимается, баннер убирается.
export function startSearchLimitBanner(): () => void {
    if (limitStarted) return () => {}

    limitStarted = true

    const unsubscribe = onSearchLimitChange(handleSearchLimit)
    const current = getSearchLimitUntil()

    if (current !== null) handleSearchLimit(current)

    return () => {
        unsubscribe()
        stopLimitTimer()
        limitBanner?.close()
        limitBanner = null
        limitStarted = false
    }
}