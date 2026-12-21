import { EN } from './i18n-en'
import { ZH } from './i18n-zh'
import { getHokenSettings } from './hoken-settings'

// Ключ — русский текст в том виде, как он написан в коде. Для русского языка текст возвращается как есть.
// Нет перевода — показывается русский. Значения подставляются в {имя}: t('Шаг {n} с', { n: 3 }).
export function t(text: string, params: Record<string, string | number> = {}): string {
    const { language } = getHokenSettings()
    const table = language === 'en' ? EN : language === 'zh' ? ZH : null
    let result = table?.[text] ?? text

    for (const [name, value] of Object.entries(params)) {
        result = result.split(`{${name}}`).join(String(value))
    }

    return result
}

// Названия частей (Куплет 2, Припев). Сами метки в данных всегда русские, переводится только показ:
// слово переводится, номер остаётся. Своё название, которого нет в таблице, показывается как есть.
export function tLabel(label: string): string {
    const match = label.match(/^(.*?)(\s+\d+)?$/)

    return match ? t(match[1]) + (match[2] ?? '') : t(label)
}
