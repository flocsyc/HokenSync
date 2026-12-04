import { findLyricsVariants } from './lyrics-find'
import { fetchLrclibRecord } from './lyrics-search'
import { getCurrentTrack } from './pulsesync'
import { dlog, dwarn, isDebugEnabled } from './log'

// Консольная команда для изучения таймкодов: скачивает текст песни из LRCLIB файлами.
//   hokenExport()        — текущая песня: все найденные варианты (JSON) и лучший вариант (.lrc)
//   hokenExport(16141480) — запись LRCLIB с этим номером (нужные номера видны в строках «[LRCLib] … search result {id: …}»):
//                            сырая запись (JSON), .lrc с таймкодами и пословная разметка (Lyricsfile), если она есть
// Файлы сохраняет сам Chromium (папка «Загрузки» или окно сохранения).

type ExportWindow = Window & { hokenExport?: (id?: number | string) => Promise<string> }

function safeName(text: string): string {
    return text.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'lyrics'
}

function download(fileName: string, content: string, type: string): void {
    const url = URL.createObjectURL(new Blob([content], { type }))
    const link = document.createElement('a')

    link.href = url
    link.download = fileName
    link.style.display = 'none'
    document.body.appendChild(link)
    link.click()
    link.remove()
    window.setTimeout(() => URL.revokeObjectURL(url), 10000)
}

// Файлы скачиваются с небольшой паузой: подряд браузер может отклонить второй.
async function downloadAll(files: Array<{ name: string; content: string; type: string }>): Promise<void> {
    for (const file of files) {
        download(file.name, file.content, file.type)
        await new Promise((resolve) => window.setTimeout(resolve, 400))
    }
}

async function exportRecord(id: number | string): Promise<string> {
    const record = await fetchLrclibRecord(id)

    if (!record) {
        const message = `[HokenSync] Запись LRCLIB ${id} не найдена (или LRCLIB не ответил).`

        dwarn(message)

        return message
    }

    const base = safeName(`${record.artistName ?? ''} - ${record.trackName ?? ''} [lrclib ${id}]`)
    const files: Array<{ name: string; content: string; type: string }> = [
        { name: `${base}.json`, content: JSON.stringify(record, null, 2), type: 'application/json' },
    ]

    if (record.syncedLyrics?.trim()) files.push({ name: `${base}.lrc`, content: record.syncedLyrics, type: 'text/plain' })
    if (record.lyricsfile?.trim()) files.push({ name: `${base}.lyricsfile.yml`, content: record.lyricsfile, type: 'text/yaml' })

    await downloadAll(files)

    const message = `[HokenSync] Скачано: ${files.map((file) => file.name).join(', ')}`

    dlog(message)

    return message
}

async function exportCurrent(): Promise<string> {
    const track = getCurrentTrack()

    if (!track) {
        const message = '[HokenSync] Сейчас ничего не играет.'

        dwarn(message)

        return message
    }

    const variants = await findLyricsVariants(
        { title: track.title, artist: track.artist, duration: track.duration, version: track.version },
        true,
    )

    if (!variants.length) {
        const message = `[HokenSync] Для «${track.title}» — ${track.artist} в LRCLIB ничего не найдено.`

        dwarn(message)

        return message
    }

    if (isDebugEnabled()) console.table(
        variants.map((variant) => ({
            название: variant.trackName,
            исполнитель: variant.artistName,
            секунд: variant.duration,
            оценка: variant.score,
            уверенный: variant.confident,
            'строк с таймкодами': variant.synced.split(/\r?\n/).filter((line) => /^\[\d+:\d+/.test(line)).length,
            'слова': Boolean(variant.words?.length),
        })),
    )

    const base = safeName(`${track.artist} - ${track.title}`)
    const best = variants[0]
    const files: Array<{ name: string; content: string; type: string }> = [
        {
            name: `${base} [варианты].json`,
            content: JSON.stringify(
                variants.map((variant) => ({
                    trackName: variant.trackName,
                    artistName: variant.artistName,
                    duration: variant.duration,
                    score: variant.score,
                    confident: variant.confident,
                    syncedLyrics: variant.synced,
                    plainLyrics: variant.plain,
                })),
                null,
                2,
            ),
            type: 'application/json',
        },
    ]

    if (best.synced.trim()) files.push({ name: `${base} [лучший].lrc`, content: best.synced, type: 'text/plain' })

    await downloadAll(files)

    const message = `[HokenSync] Скачано: ${files.map((file) => file.name).join(', ')}`

    dlog(message)

    return message
}

// Консоль страницы может быть не в том окружении, где живёт аддон (hokenExport там «не определена»), а localStorage общий:
// команду можно отдать через него. Аддон проверяет ключ раз в секунду, выполняет и стирает его.
//   localStorage.setItem('hokensync.export', 'current')   — текущая песня
//   localStorage.setItem('hokensync.export', '16141480')  — запись LRCLIB с этим номером
const EXPORT_KEY = 'hokensync.export'

export function installExportCommand(): () => void {
    const target = window as ExportWindow

    const run = (id?: number | string): Promise<string> =>
        (id === undefined ? exportCurrent() : exportRecord(id)).catch((error) => {
            const message = `[HokenSync] Скачать не удалось: ${String(error)}`

            dwarn(message)

            return message
        })

    target.hokenExport = run

    dlog(
        "[HokenSync] Скачать текст с таймкодами: localStorage.setItem('hokensync.export', 'current') (текущая песня) или localStorage.setItem('hokensync.export', '16141480') (запись LRCLIB по номеру).",
    )

    const timer = window.setInterval(() => {
        let value: string | null = null

        try {
            value = localStorage.getItem(EXPORT_KEY)

            if (value !== null) localStorage.removeItem(EXPORT_KEY)
        } catch {
            return
        }

        if (value === null) return

        const command = value.trim()

        void run(command === '' || command === 'current' ? undefined : command)
    }, 1000)

    return () => {
        window.clearInterval(timer)
        delete target.hokenExport
    }
}
