import { createButton } from './common'
import { hideTooltip } from './tooltip'
import { uiState } from './state'
import { t } from '../i18n'

// Окно ввода текста по центру экрана (новая строка, правка текста строки): затемнённая подложка, карточка, крупное поле.
// Использует те же признаки «открыто окно», что и окно подтверждения, поэтому Esc и закрытие HokenSync убирают его так же.
export interface TextDialogOptions {
    title: string
    description?: string
    value?: string
    placeholder?: string
    hint?: string
    confirmLabel: string
    // Enter или кнопка: false оставляет окно открытым (например, пустой текст), иначе окно закрывается.
    onSubmit: (value: string) => boolean | void
}

export function openTextDialog(options: TextDialogOptions): void {
    if (uiState.deleteConfirmOpen) return

    hideTooltip()
    uiState.deleteConfirmOpen = true

    const modal = document.createElement('div')
    const card = document.createElement('div')
    const title = document.createElement('div')
    const input = document.createElement('input')
    const buttons = document.createElement('div')
    let closed = false

    uiState.deleteConfirmElement = modal
    modal.className = 'hokensync-text-modal'
    card.className = 'hokensync-text-modal-card'
    title.className = 'hokensync-text-modal-title'
    title.textContent = options.title
    card.appendChild(title)

    if (options.description) {
        const description = document.createElement('div')

        description.className = 'hokensync-text-modal-desc'
        description.textContent = options.description
        card.appendChild(description)
    }

    input.type = 'text'
    input.className = 'hokensync-line-input hokensync-text-modal-input'
    input.value = options.value ?? ''
    input.placeholder = options.placeholder ?? ''
    input.autocomplete = 'off'
    input.spellcheck = false
    card.appendChild(input)

    if (options.hint) {
        const hint = document.createElement('div')

        hint.className = 'hokensync-text-modal-hint'
        hint.textContent = options.hint
        card.appendChild(hint)
    }

    const close = (): void => {
        if (closed) return

        closed = true
        modal.classList.add('is-closing')
        window.setTimeout(() => {
            modal.remove()

            if (uiState.deleteConfirmElement === modal) {
                uiState.deleteConfirmElement = null
                uiState.deleteConfirmOpen = false
            }
        }, 120)
    }

    const submit = (): void => {
        if (closed) return

        if (options.onSubmit(input.value) !== false) close()
    }

    input.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') {
            event.preventDefault()
            submit()
        } else if (event.key === 'Escape') {
            event.preventDefault()
            event.stopPropagation()
            close()
        }
    })

    buttons.className = 'hokensync-text-modal-buttons'
    buttons.append(createButton(options.confirmLabel, submit, 'primary'), createButton(t('Отмена'), close))
    card.appendChild(buttons)
    modal.appendChild(card)
    modal.addEventListener('click', (event) => {
        if (event.target === modal) close()
    })
    uiState.overlay?.appendChild(modal)

    window.requestAnimationFrame(() => {
        input.focus()
        input.select()
    })
}
