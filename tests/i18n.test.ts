import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

import { EN } from '../src/i18n-en.ts'
import { ZH } from '../src/i18n-zh.ts'

function sourceFiles(dir: string): string[] {
    return readdirSync(dir).flatMap((name) => {
        const path = join(dir, name)

        if (statSync(path).isDirectory()) return sourceFiles(path)

        return path.endsWith('.ts') && !/i18n|debug\.ts/.test(path) ? [path] : []
    })
}

// Каждая строка, переданная в t('…'), должна быть переведена на оба языка.
test('у всех t() есть английский и китайский перевод', () => {
    const missing: string[] = []

    for (const file of sourceFiles('src')) {
        const source = readFileSync(file, 'utf8')

        for (const match of source.matchAll(/\bt\(\s*'((?:[^'\\]|\\.)*)'/g)) {
            const key = match[1].replace(/\\'/g, "'").replace(/\\n/g, '\n')

            if (!(key in EN)) missing.push(`EN ${file}: ${key}`)
            if (!(key in ZH)) missing.push(`ZH ${file}: ${key}`)
        }
    }

    assert.deepEqual(missing, [])
})

test('плейсхолдеры {name} в переводах совпадают с русским ключом', () => {
    const names = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(',')
    const broken: string[] = []

    for (const [table, label] of [[EN, 'EN'], [ZH, 'ZH']] as const) {
        for (const [key, value] of Object.entries(table)) {
            if (names(key) !== names(value)) broken.push(`${label}: ${key}`)
        }
    }

    assert.deepEqual(broken, [])
})

// Повторяющийся ключ в словаре TypeScript не пропускает (TS1117), а при обычном запуске тестов он молча перезаписывается.
test('в словарях переводов нет повторяющихся ключей', () => {
    const duplicates: string[] = []

    for (const file of ['src/i18n-en.ts', 'src/i18n-zh.ts']) {
        const seen = new Set<string>()

        for (const match of readFileSync(file, 'utf8').matchAll(/^    ('(?:[^'\\]|\\.)*'):/gm)) {
            if (seen.has(match[1])) duplicates.push(`${file}: ${match[1]}`)

            seen.add(match[1])
        }
    }

    assert.deepEqual(duplicates, [])
})
