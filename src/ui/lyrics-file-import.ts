// «Из файла»: загрузка .lrc или .txt в редактор «Свой текст» — кнопкой или перетаскиванием в поле.
// LRC с таймкодами сразу сохраняется как свой текст (как «Загрузить с готовыми таймкодами»),
// обычный текст вставляется в поле для разметки.
import { decodeLyricsFile, describeLastTime, MAX_IMPORT_BYTES, parseImportedLyrics } from '../lyrics-import'
import type { WordLine } from '../lyricsfile'
import { parseTtml, ttmlToLyrics } from '../ttml'
import { formatLyricsText, parseLrc, type LyricsLine } from '../lyrics'
import { parseEnhancedLrc } from '../enhanced-lrc'
import { showDeleteConfirm } from './confirm-dialog'
import { showToast } from './toast'
import { uiState } from './state'
import { t } from '../i18n'
import { dwarn } from '../log'

const ACCEPT = '.lrc,.txt,.ttml,.xml,text/plain,application/xml'

export function pickLyricsFile(onFile: (file: File) => void): void {
    const input = document.createElement('input')

    input.type = 'file'
    input.accept = ACCEPT
    input.addEventListener('change', () => {
        const file = input.files?.[0]
        if (file) onFile(file)
    })
    input.click()
}

function isLyricsFile(file: File): boolean {
    return /\.(lrc|txt|ttml|xml)$/i.test(file.name) || file.type.startsWith('text/')
}

export async function importLyricsFile(
    file: File,
    textarea: HTMLTextAreaElement,
    onSynced: (lines: LyricsLine[], words?: WordLine[]) => void,
): Promise<void> {
    if (!isLyricsFile(file)) {
        showToast('Неподходящий файл', 'warning', t('Подходят только файлы .lrc, .txt и .ttml.'))
        return
    }

    if (file.size > MAX_IMPORT_BYTES) {
        showToast('Файл слишком большой', 'warning', t('Текст песни не бывает больше 1 МБ. Проверь, что выбран нужный файл.'))
        return
    }

    let parsed: ReturnType<typeof parseImportedLyrics>
    let decoded = ''

    try {
        decoded = decodeLyricsFile(new Uint8Array(await file.arrayBuffer()))
        parsed = parseImportedLyrics(decoded)
    } catch (error) {
        dwarn('[HokenSync] Не удалось прочитать файл текста:', error)
        showToast('Не удалось прочитать файл', 'error', t('Файл повреждён или недоступен.'))
        return
    }

    const track = uiState.currentTrack
    const songName = track ? `${track.artist || t('Неизвестный исполнитель')} — ${track.title || t('Без названия')}` : file.name

    // TTML (формат, в котором Apple Music хранит тексты): строки с таймкодами и, если есть, пословная разметка.
    if (/\.(ttml|xml)$/i.test(file.name) || /^\s*(<\?xml|<tt[\s>])/i.test(decoded)) {
        const ttml = parseTtml(decoded)

        if (!ttml.length) {
            showToast('Не удалось прочитать TTML', 'warning', t('В файле нет строк текста с временем.'))
            return
        }

        const { lines, words } = ttmlToLyrics(ttml)

        showDeleteConfirm(() => onSynced(lines, words.length ? words : undefined), {
            title: t('Загрузить TTML с таймкодами?'),
            descriptionBefore: t('Строк с таймкодами: {count}. Текст сразу сохранится как свой для песни ', { count: ttml.length }),
            highlightedText: songName,
            descriptionAfter:
                t('. Поправить время потом можно в «Изменить таймкоды отдельных строк».') +
                (words.length ? ' ' + t('Пословная разметка есть у {n} строк: слова подсвечиваются по ходу пения.', { n: words.length }) : ''),
            icon: '📄',
            confirmLabel: t('Загрузить'),
            confirmTone: 'primary',
        })
        return
    }

    // Расширенный LRC (с метками <мм:сс.хх> на словах): строки и пословная разметка.
    const enhanced = parseEnhancedLrc(decoded)

    if (enhanced) {
        const lines = parseLrc(enhanced.lrc)
        const count = lines.filter((line) => !line.isBreak).length

        showDeleteConfirm(() => onSynced(lines, enhanced.words), {
            title: t('Загрузить LRC со словами?'),
            descriptionBefore: t('Строк с таймкодами: {count}. Текст сразу сохранится как свой для песни ', { count }),
            highlightedText: songName,
            descriptionAfter:
                t('. Поправить время потом можно в «Изменить таймкоды отдельных строк».') +
                ' ' +
                t('Пословная разметка есть у {n} строк: слова подсвечиваются по ходу пения.', { n: enhanced.words.length }),
            icon: '📄',
            confirmLabel: t('Загрузить'),
            confirmTone: 'primary',
        })
        return
    }

    if (parsed.kind === 'synced') {
        const { lines, lastTime } = parsed
        const count = lines.filter((line) => !line.isBreak).length
        const duration = track?.duration
        const tooLong = typeof duration === 'number' && duration > 0 && lastTime > duration + 3

        showDeleteConfirm(() => onSynced(lines), {
            title: t('Загрузить LRC с таймкодами?'),
            descriptionBefore: t('Строк с таймкодами: {count}. Текст сразу сохранится как свой для песни ', { count }),
            highlightedText: songName,
            descriptionAfter:
                t('. Поправить время потом можно в «Изменить таймкоды отдельных строк».') +
                (tooLong
                    ? ' ' + t('Последняя строка ({time}) позже конца песни ({duration}) — возможно, файл от другой версии.', {
                          time: describeLastTime(lastTime),
                          duration: describeLastTime(duration),
                      })
                    : ''),
            icon: '📄',
            confirmLabel: t('Загрузить'),
            confirmTone: 'primary',
        })
        return
    }

    const text = formatLyricsText(parsed.text)

    if (!text) {
        showToast('Файл пустой', 'warning', t('В нём нет текста песни.'))
        return
    }

    const apply = (): void => {
        textarea.value = text
        textarea.dispatchEvent(new Event('input'))
        textarea.focus()
        showToast('Текст вставлен', 'success', t('Проверь его и поправь перед разметкой.'))
    }

    if (!textarea.value.replace(/\u200B/g, '').trim()) {
        apply()
        return
    }

    showDeleteConfirm(apply, {
        title: t('Заменить текст в поле?'),
        descriptionBefore: t('Текст из файла '),
        highlightedText: file.name,
        descriptionAfter: t(' заменит то, что сейчас в поле.'),
        icon: '📄',
        confirmLabel: t('Заменить'),
        confirmTone: 'primary',
    })
}

// Перетаскивание файла в поле. Без preventDefault окно приложения открыло бы сам файл вместо плеера.
export function attachLyricsDrop(target: HTMLElement, onFile: (file: File) => void): void {
    const hasFiles = (event: DragEvent): boolean => Boolean(event.dataTransfer?.types.includes('Files'))
    let depth = 0

    target.addEventListener('dragenter', (event) => {
        if (!hasFiles(event)) return
        event.preventDefault()
        depth += 1
        target.classList.add('hokensync-drop-target')
    })

    target.addEventListener('dragover', (event) => {
        if (!hasFiles(event)) return
        event.preventDefault()
        if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy'
    })

    target.addEventListener('dragleave', () => {
        depth = Math.max(0, depth - 1)
        if (!depth) target.classList.remove('hokensync-drop-target')
    })

    target.addEventListener('drop', (event) => {
        if (!hasFiles(event)) return
        event.preventDefault()
        depth = 0
        target.classList.remove('hokensync-drop-target')

        const file = event.dataTransfer?.files[0]
        if (file) onFile(file)
    })
}
