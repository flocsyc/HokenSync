import { createButton } from './common'
import { uiState } from './state'
import { t } from '../i18n'

// Окно подтверждения (удаление, публикация и т. п.). Вынесено из editor.ts.
export interface DeleteConfirmOptions {
    title: string
    descriptionBefore: string
    highlightedText: string
    descriptionAfter: string
    icon?: string
    countdownSeconds?: number
    confirmLabel?: string
    // Цвет кнопки подтверждения: красная для удаления, фиолетовая для обычных действий.
    confirmTone?: 'danger' | 'primary'
    // Окно закрыли, не подтвердив (кнопка «Отмена» или клик мимо карточки). Закрытие снаружи (Esc, закрытие окна HokenSync) сюда не попадает.
    onCancel?: () => void
    // Третья кнопка между «подтвердить» и «отмена»: например, «Не сохранять».
    discardLabel?: string
    onDiscard?: () => void
}

export function showDeleteConfirm(
    onConfirm: () => void,
    options: DeleteConfirmOptions,
): void {
    if (uiState.deleteConfirmOpen) return

    uiState.deleteConfirmOpen = true

    const modal = document.createElement('div')
    uiState.deleteConfirmElement = modal
    modal.classList.add('hokensync-delete-modal')

    Object.assign(modal.style, {
        position: 'fixed',
        inset: '0',
        zIndex: '100000',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '24px',
        background: 'rgba(0, 0, 0, 0.58)',
        backdropFilter: 'blur(8px)',
    })

    const card = document.createElement('div')
    card.classList.add('hokensync-delete-modal-card')
    Object.assign(card.style, {
        width: 'min(460px, 100%)',
        boxSizing: 'border-box',
        padding: '28px 28px 24px',
        borderRadius: '18px',
        background: '#242424',
        border: '1px solid rgba(255, 255, 255, 0.09)',
        boxShadow: '0 18px 60px rgba(0, 0, 0, 0.45)',
        textAlign: 'center',
    })

    const face = document.createElement('div')
    Object.assign(face.style, {
        width: '64px',
        height: '64px',
        margin: '0 auto 18px',
        borderRadius: '50%',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        background: 'rgba(255, 255, 255, 0.07)',
        border: '1px solid rgba(255, 255, 255, 0.1)',
        color: '#f2f2f2',
        fontSize: '32px',
        fontWeight: '600',
        lineHeight: '1',
        fontVariantNumeric: 'tabular-nums',
        boxShadow: '0 6px 24px rgba(0, 0, 0, 0.18)',
    })

    const countdownText = document.createElement('span')
    countdownText.className = 'hokensync-countdown-text'
    countdownText.textContent = options.icon ?? '🥺'

    face.appendChild(countdownText)
    card.appendChild(face)

    const title = document.createElement('div')
    Object.assign(title.style, {
        marginBottom: '12px',
        color: '#ffffff',
        fontSize: '20px',
        fontWeight: '700',
    })
    title.textContent = options.title
    card.appendChild(title)

    const description = document.createElement('div')
    Object.assign(description.style, {
        color: '#a9a9a9',
        fontSize: '14px',
        lineHeight: '1.55',
        marginBottom: '24px',
    })

    description.appendChild(document.createTextNode(options.descriptionBefore))

    const highlightedText = document.createElement('span')
    Object.assign(highlightedText.style, {
        color: '#dedede',
        fontWeight: '600',
    })
    highlightedText.textContent = options.highlightedText
    description.appendChild(highlightedText)
    description.appendChild(document.createTextNode(options.descriptionAfter))
    card.appendChild(description)

    const buttons = document.createElement('div')
    Object.assign(buttons.style, {
        display: 'flex',
        gap: '10px',
        justifyContent: 'center',
    })

    let confirmed = false
    let closed = false
    let countdownTimer: number | null = null
    let countdownRemaining = Math.max(0, Math.floor(options.countdownSeconds ?? 0))

    const closeModal = (): void => {
        if (closed) return

        closed = true

        if (countdownTimer !== null) {
            window.clearInterval(countdownTimer)
            countdownTimer = null
        }

        if (!confirmed) options.onCancel?.()

        modal.classList.add('hokensync-modal-closing')
        card.classList.add('hokensync-modal-card-closing')

        window.setTimeout(() => {
            modal.remove()

            if (uiState.deleteConfirmElement === modal) {
                uiState.deleteConfirmElement = null
                uiState.deleteConfirmOpen = false
            }
        }, 120)
    }

    const deleteConfirmButton = createButton(
        options.confirmLabel ?? t('Удалить'),
        () => {
            if (deleteConfirmButton.disabled) return
            confirmed = true
            closeModal()
            onConfirm()
        },
        options.confirmTone ?? 'danger',
    )

    const cancelButton = createButton(t('Отмена'), closeModal)

    Object.assign(deleteConfirmButton.style, { minWidth: '120px' })
    Object.assign(cancelButton.style, { minWidth: '120px' })

    buttons.appendChild(deleteConfirmButton)

    // Третья кнопка тоже ждёт конца обратного отсчёта: иначе через неё можно обойти защиту от случайного нажатия.
    let discardButton: HTMLButtonElement | null = null

    if (options.onDiscard) {
        discardButton = createButton(options.discardLabel ?? t('Не сохранять'), () => {
            confirmed = true
            closeModal()
            options.onDiscard?.()
        })

        Object.assign(discardButton.style, { minWidth: '120px' })
        buttons.appendChild(discardButton)
    }

    buttons.appendChild(cancelButton)
    card.appendChild(buttons)
    modal.appendChild(card)
    uiState.overlay?.appendChild(modal)

    const animateCountdownTick = (): void => {
        countdownText.classList.remove('hokensync-countdown-tick')
        void countdownText.offsetWidth
        countdownText.classList.add('hokensync-countdown-tick')
    }

    const finishCountdown = (): void => {
        if (countdownTimer !== null) {
            window.clearInterval(countdownTimer)
            countdownTimer = null
        }

        countdownText.classList.remove('hokensync-countdown-tick')
        countdownText.classList.remove('hokensync-countdown-complete')
        countdownText.textContent = options.icon ?? '🥺'
        void countdownText.offsetWidth
        countdownText.classList.add('hokensync-countdown-complete')
        deleteConfirmButton.disabled = false
        if (discardButton) discardButton.disabled = false
        deleteConfirmButton.classList.add('hokensync-delete-ready')
        deleteConfirmButton.focus()
    }

    modal.addEventListener('click', (event) => {
        if (event.target === modal) closeModal()
    })

    if (countdownRemaining > 0) {
        deleteConfirmButton.disabled = true
        if (discardButton) discardButton.disabled = true
        deleteConfirmButton.classList.remove('hokensync-delete-ready')
        countdownText.textContent = String(countdownRemaining)
        countdownText.classList.remove('hokensync-countdown-complete')
        animateCountdownTick()
        cancelButton.focus()

        countdownTimer = window.setInterval(() => {
            if (!modal.isConnected) {
                if (countdownTimer !== null) {
                    window.clearInterval(countdownTimer)
                    countdownTimer = null
                }
                return
            }

            countdownRemaining -= 1

            if (countdownRemaining <= 0) {
                finishCountdown()
                return
            }

            countdownText.textContent = String(countdownRemaining)
            animateCountdownTick()
        }, 1000)
    } else {
        deleteConfirmButton.disabled = false
        deleteConfirmButton.focus()
    }
}
