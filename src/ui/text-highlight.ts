import { isSectionLabel } from '../lyrics'

// Подсветка названий частей (Куплет, Припев, [Проигрыш]...) только в поле ввода.
// Текст рисуется в слое под прозрачным textarea с теми же размерами шрифта, поэтому в LRC эти метки не попадают.
export function attachSectionHighlight(
    textarea: HTMLTextAreaElement,
    backdrop: HTMLElement,
): () => void {
    const render = (): void => {
        const fragment = document.createDocumentFragment()
        const lines = textarea.value.split('\n')

        lines.forEach((line, index) => {
            const span = document.createElement('span')

            if (isSectionLabel(line)) span.className = 'hokensync-hl-label'

            span.textContent = line
            fragment.appendChild(span)

            if (index < lines.length - 1) fragment.appendChild(document.createTextNode('\n'))
        })

        // Невидимый символ в конце: последняя пустая строка занимает место так же, как в textarea.
        fragment.appendChild(document.createTextNode('\u200B'))

        backdrop.replaceChildren(fragment)
        backdrop.scrollTop = textarea.scrollTop
    }

    textarea.addEventListener('input', render)

    textarea.addEventListener('scroll', () => {
        backdrop.scrollTop = textarea.scrollTop
    })

    render()

    return render
}
