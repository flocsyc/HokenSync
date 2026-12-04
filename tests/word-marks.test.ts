import { test } from 'node:test'
import assert from 'node:assert/strict'

import { buildMarkLines, clearMarks, confirmLine, copyFromRepeat, countMarked, countSyllables, isMarked, layoutWords, lineEnd, markWord, nudgeMark, restoreSnapshot, snapshotOf, splitWords, toWordLines } from '../src/word-marks.ts'
import { parseEnhancedLrc } from '../src/enhanced-lrc.ts'
import { toEnhancedLrc } from '../src/lyricsfile.ts'

const lrc = '[00:10.00] раз два три\n[00:14.00] четыре пять\n[00:18.00] \n[00:30.00] шесть'

test('строки для разметки: слова, конец строки по следующей записи, у последней по длительности', () => {
    const lines = buildMarkLines(lrc, undefined, 40)

    assert.equal(lines.length, 3)
    assert.deepEqual(lines[0].words, ['раз', 'два', 'три'])
    assert.equal(lines[0].start, 10)
    assert.equal(lines[0].end, 14)
    // Вторая кончается на проигрыше, последняя — на длительности песни.
    assert.equal(lines[1].end, 18)
    assert.equal(lines[2].end, 40)
})

test('знаки без букв и цифр не считаются словами: тире и многоточие приклеиваются к соседнему слову', () => {
    assert.deepEqual(splitWords('Ты — моя вселенная'), ['Ты —', 'моя', 'вселенная'])
    assert.deepEqual(splitWords('— Привет, мир'), ['— Привет,', 'мир'])
    assert.deepEqual(splitWords('Вот ... и всё - да'), ['Вот ...', 'и', 'всё -', 'да'])
    assert.deepEqual(splitWords('...'), ['...'])
    assert.deepEqual(splitWords('Раз 2 три'), ['Раз', '2', 'три'])
    assert.deepEqual(buildMarkLines('[00:10.00] Ты — моя\n[00:20.00] дальше', undefined, 40)[0].words, ['Ты —', 'моя'])
})

test('отметки: слова по порядку, пропускать нельзя, время зажато между соседями, конец отдельно', () => {
    const [line] = buildMarkLines(lrc, undefined, 40)

    // Третье слово перед первым не поставить, конец раньше слов тоже.
    assert.equal(markWord(line, 2, 11), false)
    assert.equal(markWord(line, 3, 12), false)
    assert.equal(markWord(line, 0, 10.1), true)
    assert.equal(markWord(line, 1, 10.6), true)
    // Нажатие раньше предыдущей отметки не создаёт слово нулевой длины.
    assert.equal(markWord(line, 2, 10.3), true)
    assert.ok(line.marks[2] > line.marks[1])
    assert.equal(isMarked(line), true)
    assert.equal(markWord(line, 3, 12), true)
    assert.equal(line.endMark, 12)
    // Переставить среднее слово: не раньше первого и не позже третьего.
    assert.equal(markWord(line, 1, 0), true)
    assert.ok(line.marks[1] > line.marks[0])
    assert.equal(markWord(line, 1, 99), true)
    assert.ok(line.marks[1] < line.marks[2])
})

test('снимок отметок: правку можно откатить, строку можно очистить', () => {
    const [line] = buildMarkLines(lrc, undefined, 40)

    markWord(line, 0, 10.1)
    markWord(line, 1, 10.6)
    markWord(line, 2, 11.2)
    markWord(line, 3, 12)

    const before = snapshotOf(line)

    markWord(line, 1, 10.9)
    nudgeMark(line, 3, 0.5)

    assert.notDeepEqual(line.marks, before.marks)

    restoreSnapshot(line, before)

    assert.deepEqual(line.marks, [10.1, 10.6, 11.2])
    assert.equal(line.endMark, 12)

    clearMarks(line)

    assert.equal(line.marks.length, 0)
})

test('слоги и черновая раскладка: по слогам, с паузой после знаков, непроверенная и в разметку не попадает', () => {
    assert.equal(countSyllables('вселенная'), 4)
    assert.equal(countSyllables('hello'), 2)
    assert.equal(countSyllables('Ш'), 1)

    const [line] = buildMarkLines('[00:10.00] ми, ма мааа\n[00:20.00] дальше', undefined, 40)

    layoutWords(line)

    assert.equal(line.provisional, true)
    assert.equal(line.marks.length, 3)
    assert.equal(line.marks[0], 10)
    // После «ми,» пауза: второе слово начинается позже, чем при равных слогах.
    assert.ok(line.marks[1] - line.marks[0] > (line.marks[2] - line.marks[1]) / 3)
    assert.ok(line.endMark! > line.marks[2])
    assert.equal(isMarked(line), false)
    assert.equal(toWordLines([line]).length, 0)

    // Короткий слот: слова сжимаются, но не короче 0,15 с на слог.
    const [tight] = buildMarkLines('[00:10.00] ми ма\n[00:10.20] х', undefined, 40)

    layoutWords(tight)

    assert.ok(tight.endMark! - tight.start >= 2 * 0.15 - 0.001)
})

test('toWordLines: только размеченные строки, слово кончается на начале следующего', () => {
    const lines = buildMarkLines(lrc, undefined, 40)

    markWord(lines[0], 0, 10.1)
    markWord(lines[0], 1, 10.6)
    markWord(lines[0], 2, 11.2)
    markWord(lines[0], 3, 12)
    // Вторая размечена наполовину: в результат не попадает.
    markWord(lines[1], 0, 14.2)

    assert.equal(countMarked(lines), 1)

    const result = toWordLines(lines)

    assert.equal(result.length, 1)
    assert.equal(result[0].start, 10)
    assert.deepEqual(result[0].words.map((word) => [word.text, word.start, word.end]), [['раз ', 10.1, 10.6], ['два ', 10.6, 11.2], ['три', 11.2, 12]])
})

test('конец последнего слова без отметки: 0,8 с, но не позже конца строки', () => {
    const lines = buildMarkLines(lrc, undefined, 40)

    markWord(lines[1], 0, 14.5)
    markWord(lines[1], 1, 15)

    assert.equal(toWordLines(lines)[0].words[1].end, 15.8)

    const short = buildMarkLines('[00:10.00] раз\n[00:10.30] два', undefined, 40)

    markWord(short[0], 0, 10.1)

    assert.equal(toWordLines(short)[0].words[0].end, 10.3)
})

test('сдвиг отметки: шагом, не за соседей, конец двигается отдельно', () => {
    const [line] = buildMarkLines(lrc, undefined, 40)

    markWord(line, 0, 10)
    markWord(line, 1, 10.5)
    markWord(line, 2, 11)
    markWord(line, 3, 12)

    assert.equal(nudgeMark(line, 1, 0.1), true)
    assert.equal(line.marks[1], 10.6)
    assert.equal(nudgeMark(line, 1, 10), true)
    assert.ok(line.marks[1] < line.marks[2])
    assert.equal(nudgeMark(line, 3, -100), true)
    assert.ok(lineEnd(line) > line.marks[2])
    // Слова с таким номером ещё нет — двигать нечего.
    assert.equal(nudgeMark(line, 4, 0.1), false)
    assert.equal(nudgeMark(buildMarkLines(lrc, undefined, 40)[0], 1, 0.1), false)
})

test('прошлая разметка подхватывается, если слов столько же; слова поправили — не подхватывается', () => {
    const lines = buildMarkLines(lrc, undefined, 40)

    markWord(lines[0], 0, 10.2)
    markWord(lines[0], 1, 10.7)
    markWord(lines[0], 2, 11.3)
    markWord(lines[0], 3, 12)

    const saved = toWordLines(lines)
    const again = buildMarkLines(lrc, saved, 40)

    assert.deepEqual(again[0].marks, [10.2, 10.7, 11.3])
    assert.equal(again[0].endMark, 12)
    assert.equal(isMarked(again[0]), true)
    assert.equal(again[1].marks.length, 0)
    assert.equal(buildMarkLines('[00:10.00] раз два три четыре', saved, 40)[0].marks.length, 0)
})

test('перенос с повтора: время берётся от начала такой же строки, помечается непроверенным', () => {
    const text = '[00:10.00] раз два три\n[00:14.00] другое\n[00:30.00] раз два три\n[00:34.00] конец'
    const lines = buildMarkLines(text, undefined, 50)

    markWord(lines[0], 0, 10.1)
    markWord(lines[0], 1, 10.6)
    markWord(lines[0], 2, 11.2)
    markWord(lines[0], 3, 12)

    assert.equal(copyFromRepeat(lines[1], lines), false)
    assert.equal(copyFromRepeat(lines[2], lines), true)
    assert.equal(lines[2].provisional, true)
    assert.deepEqual(lines[2].marks, [30.1, 30.6, 31.2])
    assert.equal(lines[2].endMark, 32)
    // Непроверенное в разметку и счёт не попадает, пока строку не подтвердят.
    assert.equal(isMarked(lines[2]), false)
    assert.equal(toWordLines(lines).length, 1)

    confirmLine(lines[2])

    assert.equal(toWordLines(lines).length, 2)

    // Любая отметка тоже подтверждает.
    clearMarks(lines[2])
    copyFromRepeat(lines[2], lines)
    markWord(lines[2], 1, 30.7)

    assert.equal(lines[2].provisional, false)
})

test('перенос с повтора: разметка длиннее строки сжимается', () => {
    const text = '[00:10.00] раз два\n[00:20.00] раз два\n[00:21.00] конец'
    const lines = buildMarkLines(text, undefined, 50)

    markWord(lines[0], 0, 10)
    markWord(lines[0], 1, 14)
    markWord(lines[0], 2, 18)

    assert.equal(copyFromRepeat(lines[1], lines), true)
    // Строка в слоте 1 с (+1 с запаса): конец не позже 22 с.
    assert.ok(lineEnd(lines[1]) <= 22.001)
    assert.ok(lines[1].marks[1] > lines[1].marks[0])
})

test('расширенный LRC: файл со словами читается обратно, обычный LRC даёт null', () => {
    const lines = buildMarkLines(lrc, undefined, 40)

    markWord(lines[0], 0, 10.1)
    markWord(lines[0], 1, 10.6)
    markWord(lines[0], 2, 11.2)
    markWord(lines[0], 3, 12)

    const enhanced = toEnhancedLrc(lrc, toWordLines(lines))

    assert.match(enhanced, /^\[00:10\.00\] <00:10\.10>раз <00:10\.60>два <00:11\.20>три<00:12\.00>/)

    const parsed = parseEnhancedLrc(enhanced)

    assert.ok(parsed)
    assert.equal(parsed.lrc.split('\n')[0], '[00:10.00] раз два три')
    assert.equal(parsed.lrc.split('\n')[1], '[00:14.00] четыре пять')
    assert.equal(parsed.words.length, 1)
    assert.deepEqual(parsed.words[0].words.map((word) => [word.text.trim(), word.start, word.end]), [['раз', 10.1, 10.6], ['два', 10.6, 11.2], ['три', 11.2, 12]])
    assert.equal(parseEnhancedLrc(lrc), null)
})
