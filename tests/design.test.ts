import { test } from 'node:test'
import assert from 'node:assert/strict'

import { getHokenSettings } from '../src/hoken-settings.ts'
import { bindHostApi } from '../src/pulsesync.ts'

// Настройки ставят атрибуты на <html>: в Node хватает простой заглушки документа.
const attributes = new Map<string, string>()

Object.assign(globalThis, {
    document: {
        documentElement: { setAttribute: (name: string, value: string) => attributes.set(name, value) },
        querySelectorAll: () => [],
    },
})

let values: Record<string, unknown> = {}
let notify: () => void = () => {}

bindHostApi({
    player: { onChange: () => () => {}, getSnapshot: async () => ({}) },
    client: {},
    settings: {
        getCurrent: () => values,
        onChange: (listener: () => void) => {
            notify = listener

            return () => {}
        },
    },
    resources: {},
} as never)

function design() {
    const settings = getHokenSettings()

    return {
        theme: settings.floatingTheme,
        ymGlass: settings.glassYandexWindows,
        glass: settings.glass,
        cover: settings.coverBackground,
        pulse: settings.beatShake,
    }
}

const ALL_OFF = { theme: false, ymGlass: false, glass: false, cover: false, pulse: false }

test('по умолчанию оформление выключено: Яндекс Музыка как обычно, работа с текстами остаётся', () => {
    const settings = getHokenSettings()

    assert.equal(settings.design, false)
    assert.deepEqual(design(), ALL_OFF)
    assert.equal(settings.lyricsPage, true)
    assert.equal(attributes.get('data-hokensync-design'), 'off')
    assert.equal(attributes.get('data-hokensync-theme'), 'off')
    assert.equal(attributes.get('data-hokensync-ymglass'), 'off')
    assert.equal(attributes.get('data-hokensync-cover'), 'off')
    assert.equal(attributes.get('data-hokensync-beat'), 'off')
    assert.equal(attributes.get('data-hokensync-style'), 'normal')
})

test('«Тема HokenSync» — единственный переключатель: включает всё сразу, старые отдельные настройки игнорируются', () => {
    values = { design: true }
    notify()

    assert.deepEqual(design(), { theme: true, ymGlass: true, glass: true, cover: true, pulse: true })
    assert.equal(attributes.get('data-hokensync-design'), 'on')
    assert.equal(attributes.get('data-hokensync-style'), 'glass')

    // Старые сохранённые значения подпунктов (например, «Фон из обложки» выключен) больше ничего не меняют.
    values = { design: true, coverBackground: false, windowStyle: 1, glassYandexWindows: false, beatShake: false }
    notify()

    assert.deepEqual(design(), { theme: true, ymGlass: true, glass: true, cover: true, pulse: true })

    values = { design: false, floatingTheme: true, glassYandexWindows: true, coverBackground: true, beatShake: true, windowStyle: 2 }
    notify()

    assert.deepEqual(design(), ALL_OFF)
    assert.equal(attributes.get('data-hokensync-design'), 'off')
})
