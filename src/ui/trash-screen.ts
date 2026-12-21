// Экран «Удалённые тексты»: последние удалённые свои тексты (storage.ts, loadTrash). Отсюда текст можно вернуть в «Мои тексты»
// или убрать окончательно. Открывается кнопкой «Удалённые» внизу списка «Мои тексты».
import { t } from '../i18n'
import { clearTrash, loadTrash, removeFromTrash, restoreFromTrash, type TrashItem } from '../storage'
import { createButton, setContent } from './common'
import { showDeleteConfirm } from './confirm-dialog'
import { uiState } from './state'
import { showToast } from './toast'

function nameOf(item: TrashItem): string {
    return `${item.lyrics.artist || t('Неизвестный исполнитель')} — ${item.lyrics.title || t('Без названия')}`
}

export function renderTrashScreen(): void {
    if (!uiState.content) return

    uiState.currentMode = 'text'
    setContent()

    const wrapper = document.createElement('div')
    const title = document.createElement('div')
    const description = document.createElement('div')
    const list = document.createElement('div')
    const footer = document.createElement('div')

    wrapper.id = 'hokensync-trash'
    title.className = 'hokensync-library-title'
    title.textContent = t('Удалённые тексты')
    description.className = 'hokensync-library-description'
    description.textContent = t('Хранятся 30 дней, последние 10. Вернуть можно, если для песни нет другого своего текста.')
    list.className = 'hs-trash-list'
    footer.id = 'hokensync-library-footer'

    const render = (): void => {
        const items = loadTrash()

        list.replaceChildren()

        if (!items.length) {
            const empty = document.createElement('div')

            empty.className = 'hs-trash-empty'
            empty.textContent = t('Удалённых текстов нет')
            list.appendChild(empty)
        }

        for (const item of items) {
            const row = document.createElement('div')
            const text = document.createElement('div')
            const name = document.createElement('div')
            const meta = document.createElement('div')
            const actions = document.createElement('div')

            row.className = 'hs-trash-row'
            text.className = 'hs-trash-text'
            name.className = 'hs-trash-name'
            name.textContent = nameOf(item)
            meta.className = 'hs-trash-meta'
            meta.textContent = t('Удалён {date}', { date: new Date(item.deletedAt).toLocaleDateString(undefined, { day: 'numeric', month: 'long' }) })
            text.append(name, meta)
            actions.className = 'hs-trash-actions'

            actions.append(
                createButton(
                    t('Вернуть'),
                    () => {
                        const result = restoreFromTrash(item.deletedAt)

                        if (result === 'ok') showToast('Текст возвращён', 'success', t('Он снова в «Мои тексты».'))
                        else if (result === 'exists') showToast('Не вернуть', 'warning', t('Для этой песни уже есть другой свой текст. Сначала удали его.'))
                        else showToast('Не удалось вернуть', 'error', t('Текст остался в «Удалённых».'))

                        render()
                    },
                    'primary',
                ),
                createButton(t('Убрать'), () => {
                    removeFromTrash(item.deletedAt)
                    render()
                }),
            )

            row.append(text, actions)
            list.appendChild(row)
        }

        clearButton.hidden = items.length === 0
    }

    const clearButton = createButton(t('Очистить всё'), () => {
        showDeleteConfirm(
            () => {
                clearTrash()
                render()
            },
            {
                title: t('Очистить удалённые?'),
                descriptionBefore: t('Все удалённые тексты '),
                highlightedText: t('исчезнут навсегда'),
                descriptionAfter: t('. Вернуть их будет нельзя.'),
                icon: '🥺',
            },
        )
    })
    const backButton = createButton(t('Назад'), () => uiState.navigation.showSavedLyricsList())

    clearButton.style.marginRight = 'auto'
    footer.append(clearButton, backButton)
    wrapper.append(title, description, list, footer)
    uiState.content.appendChild(wrapper)
    render()
}
