// Весь вывод аддона в консоль идёт через этот файл и только в режиме отладки: переключатель «Журнал в консоль» в настройках
// HokenSync (или запасной флаг localStorage.setItem('hokensync.debug', '1')). Без них консоль чистая (в том числе от
// предупреждений и ошибок): аддон ничего не пишет в консоль PulseSync и не выводит туда тексты песен пользователя.
// Выключить флаг: localStorage.removeItem('hokensync.debug').
let cached: boolean | null = null
let checkedAt = 0
// Значение переключателя из настроек: его выставляет hoken-settings.ts (сам log.ts настроек не читает, чтобы не было круга импортов).
let fromSettings = false

export function setDebugFromSettings(on: boolean): void {
    fromSettings = on
}

export function isDebugEnabled(): boolean {
    if (fromSettings) return true

    // Флаг перечитываем не чаще раза в секунду: журнал зовут часто, а флаг меняют руками в консоли.
    const now = Date.now()

    if (cached === null || now - checkedAt > 1000) {
        checkedAt = now

        try {
            cached = localStorage.getItem('hokensync.debug') === '1'
        } catch {
            cached = false
        }
    }

    return cached
}

export function dlog(...args: unknown[]): void {
    if (isDebugEnabled()) console.log(...args)
}

export function dwarn(...args: unknown[]): void {
    if (isDebugEnabled()) console.warn(...args)
}

export function derror(...args: unknown[]): void {
    if (isDebugEnabled()) console.error(...args)
}

export function dtable(data: unknown): void {
    if (isDebugEnabled()) console.table(data)
}
