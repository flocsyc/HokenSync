import { test } from 'node:test'
import assert from 'node:assert/strict'

import { buildMarkLines, clearMarks, confirmLine, copyFromRepeat, countMarked, countSyllables, isDone, isMarked, fitToEnd, layoutWords, lineEnd, markWord, nudgeMark, restoreSnapshot, setWordEnd, shiftWords, skipLine, snapshotOf, splitEqually, splitWords, toWordLines, wordEnd } from '../src/word-marks.ts'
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

test('строки без букв и цифр («♪», «— — —») на разметку слов не берутся', () => {
    const lines = buildMarkLines('[00:01.00] — — —\n[00:05.00] ♪\n[00:09.00] слово\n[00:12.00] ...', undefined, 20)

    assert.deepEqual(lines.map((line) => line.words), [['слово']])
})


function marked(text: string, times: number[], end: number) {
    const [line] = buildMarkLines(text, undefined, 40)

    times.forEach((time, index) => markWord(line, index, time))
    markWord(line, times.length, end)

    return line
}

test('конец слова отдельно от начала следующего: пауза внутри строки', () => {
    const line = marked('[00:10.00] раз два три\n[00:20.00] дальше', [10, 11, 12], 13)

    // По умолчанию конец слова — начало следующего.
    assert.equal(wordEnd(line, 0), 11)
    assert.equal(wordEnd(line, 2), 13)

    // Конец второго слова раньше начала третьего: между ними пауза.
    assert.equal(setWordEnd(line, 1, 11.4), true)
    assert.equal(wordEnd(line, 1), 11.4)
    assert.equal(line.marks[2], 12)

    const words = toWordLines([line])[0].words

    assert.deepEqual(words.map((word) => [word.start, word.end]), [[10, 11], [11, 11.4], [12, 13]])

    // Конец не раньше начала самого слова и не позже начала следующего (иначе пауза снимается).
    setWordEnd(line, 1, 0)
    assert.ok(wordEnd(line, 1) > 11)
    setWordEnd(line, 1, 99)
    assert.equal(line.pauses, undefined)
    assert.equal(wordEnd(line, 1), 12)

    // Конец последнего слова — отметка «конец».
    assert.equal(setWordEnd(line, 2, 13.5), true)
    assert.equal(lineEnd(line), 13.5)
    assert.equal(setWordEnd(line, 3, 1), false)
})

test('пауза слетает, если соседнее слово подвинули вплотную', () => {
    const line = marked('[00:10.00] раз два три\n[00:20.00] дальше', [10, 11, 12], 13)

    setWordEnd(line, 0, 10.5)
    assert.equal(wordEnd(line, 0), 10.5)

    // Второе слово подвинули вплотную к концу первого: пауза больше не помещается и снимается.
    markWord(line, 1, 10.5)
    assert.equal(line.pauses, undefined)
    assert.equal(wordEnd(line, 0), 10.5)
})

test('паузы сохраняются в разметке, подхватываются при открытии и пишутся в расширенный LRC', () => {
    const text = '[00:10.00] раз два три\n[00:20.00] дальше'
    const line = marked(text, [10, 11, 12], 13)

    setWordEnd(line, 1, 11.4)

    const saved = toWordLines([line])
    const again = buildMarkLines(text, saved, 40)

    assert.equal(again[0].pauses?.[1], 11.4)
    assert.equal(again[0].pauses?.[0], undefined)

    const enhanced = toEnhancedLrc(text, saved)

    assert.match(enhanced, /^\[00:10\.00\] <00:10\.00>раз <00:11\.00>два<00:11\.40> <00:12\.00>три<00:13\.00>/)

    const parsed = parseEnhancedLrc(enhanced)

    assert.ok(parsed)
    assert.deepEqual(parsed.words[0].words.map((word) => [word.text.trim(), word.start, word.end]), [['раз', 10, 11], ['два', 11, 11.4], ['три', 12, 13]])
})

test('поровну: время строки делится на слова, у 3 слов за 9 секунд по 3', () => {
    const [line] = buildMarkLines('[00:10.00] раз два три\n[00:19.00] дальше', undefined, 40)

    assert.equal(splitEqually(line), true)
    assert.deepEqual(line.marks, [10, 13, 16])
    assert.equal(line.endMark, 19)
    assert.equal(isMarked(line), true)
    assert.deepEqual(toWordLines([line])[0].words.map((word) => [word.start, word.end]), [[10, 13], [13, 16], [16, 19]])

    // Строка без времени (слот короче, чем нужно на слова) не делится.
    const [tight] = buildMarkLines('[00:10.00] раз два три\n[00:10.03] дальше', undefined, 40)

    assert.equal(splitEqually(tight), false)
})

test('без слов: строка пропущена, слов у неё нет, но она считается пройденной', () => {
    const [line] = buildMarkLines('[00:10.00] раз два\n[00:15.00] дальше', undefined, 40)

    markWord(line, 0, 10)
    skipLine(line)

    assert.equal(line.skipped, true)
    assert.equal(line.marks.length, 0)
    assert.equal(isMarked(line), false)
    assert.equal(isDone(line), true)
    assert.equal(toWordLines([line]).length, 0)

    // Из сохранённого списка пропущенных строка читается как пропущенная.
    assert.equal(buildMarkLines('[00:10.00] раз два\n[00:15.00] дальше', undefined, 40, [10])[0].skipped, true)

    // Любая разметка снимает пропуск.
    splitEqually(line)

    assert.equal(line.skipped, undefined)

    const snapshot = snapshotOf(line)

    skipLine(line)
    restoreSnapshot(line, snapshot)

    assert.equal(line.skipped, undefined)
    assert.equal(isMarked(line), true)
})

test('черновая раскладка: короткие служебные слова получают меньше времени, чем слог полноценного слова', () => {
    const [line] = buildMarkLines('[00:10.00] я иду в дом\n[00:20.00] дальше', undefined, 40)

    layoutWords(line)

    const [me, going, into, house] = line.marks.map((mark, index) => (line.marks[index + 1] ?? line.endMark!) - mark)

    // «я» и «в» короче «дом» (один слог), «иду» (два слога) длиннее «дом».
    assert.ok(me < house)
    assert.ok(into < house)
    assert.ok(going > house)
    assert.ok(Math.abs(me - into) < 1e-6)
})

test('слова и конец строки не заходят за начало следующей строки', () => {
    const lines = buildMarkLines('[00:10.00] раз два три\n[00:14.00] дальше', undefined, 40)
    const line = lines[0]

    markWord(line, 0, 10)
    markWord(line, 1, 11)
    markWord(line, 2, 12)
    // Последнее слово и конец строки не уезжают за 14 с (начало следующей строки).
    markWord(line, 2, 30)
    assert.ok(line.marks[2] < 14)
    markWord(line, 3, 30)
    assert.ok(lineEnd(line) <= 14)

    // Следующую строку сдвинули раньше: слова и конец подтягиваются под её начало.
    line.end = 11.5
    fitToEnd(line)
    assert.ok(line.marks.every((mark) => mark < 11.5))
    assert.ok(line.marks[0] < line.marks[1] && line.marks[1] < line.marks[2])
    assert.ok(lineEnd(line) <= 11.5)
    assert.ok(toWordLines([line])[0].words.every((word) => word.end <= 11.5))
})

test('shiftWords: все слова, паузы и конец едут на одно расстояние, сдвиг зажимается', () => {
    const line = { text: 'один два три', start: 10, end: 16, words: ['один', 'два', 'три'], marks: [10.5, 12, 13.5], endMark: 15, pauses: [11.5, undefined] as Array<number | undefined> }

    assert.equal(shiftWords(line, 0.3), 0.3)
    assert.deepEqual(line.marks, [10.8, 12.3, 13.8])
    assert.equal(line.endMark, 15.3)
    assert.deepEqual(line.pauses, [11.8, undefined])

    // Вперёд дальше конца строки нельзя: последнее слово остаётся не позже конца минус зазор, а конец не выходит за него
    const moved = shiftWords(line, 5)

    assert.ok(moved < 5)
    assert.ok(line.endMark! <= 16 + 1e-9)
    assert.ok(line.marks[2] <= 16)

    // Назад: первое слово не уходит раньше нуля
    const early = { text: 'а б', start: 0.2, end: 3, words: ['а', 'б'], marks: [0.2, 1], endMark: undefined, pauses: undefined as Array<number | undefined> | undefined }

    assert.equal(shiftWords(early, -1), -0.2)
    assert.deepEqual(early.marks, [0, 0.8])
    assert.equal(shiftWords({ ...early, marks: [] }, 1), 0)
})
