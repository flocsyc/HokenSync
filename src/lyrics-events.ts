import { dwarn } from './log'
// Уведомление «тексты изменились»: сохранили, удалили, включили или выключили свой текст, изменился найденный.
// Нужно, чтобы кнопка текста и страница текста узнавали об этом сразу, без опроса.
const listeners = new Set<() => void>()

export function onLyricsChange(listener: () => void): () => void {
    listeners.add(listener)

    return () => {
        listeners.delete(listener)
    }
}

export function emitLyricsChange(): void {
    for (const listener of [...listeners]) {
        try {
            listener()
        } catch (error) {
            dwarn('[HokenSync] Ошибка в обработчике изменения текстов:', error)
        }
    }
}
