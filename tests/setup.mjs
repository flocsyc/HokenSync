// Подготовка к тестам на встроенном раннере Node (node --test), без лишних зависимостей:
// 1) импорт './keys' без расширения находит './keys.ts' (как в Vite);
// 2) минимальные заглушки браузера: window, localStorage, sessionStorage.
import { registerHooks } from 'node:module'

registerHooks({
    resolve(specifier, context, nextResolve) {
        if (/^\.{1,2}\//.test(specifier) && !/\.[cm]?[jt]s$/.test(specifier)) {
            try {
                return nextResolve(`${specifier}.ts`, context)
            } catch {
                // Не TS-модуль — обычное разрешение.
            }
        }

        return nextResolve(specifier, context)
    },
})

class MemoryStorage {
    #data = new Map()
    get length() { return this.#data.size }
    key(index) { return [...this.#data.keys()][index] ?? null }
    getItem(key) { return this.#data.has(key) ? this.#data.get(key) : null }
    setItem(key, value) { this.#data.set(key, String(value)) }
    removeItem(key) { this.#data.delete(key) }
    clear() { this.#data.clear() }
}

globalThis.window = globalThis
globalThis.localStorage = new MemoryStorage()
globalThis.sessionStorage = new MemoryStorage()
globalThis.addEventListener ??= () => {}
globalThis.removeEventListener ??= () => {}
