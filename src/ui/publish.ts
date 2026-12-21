import { getPublishedMark, savedKind, setPublishedMark, type SavedLyrics } from '../storage'
import { buildLyricsfile, describeTiming } from '../lyricsfile-export'
import { formatTime } from '../lyrics'
import { hasLrclibSyncedLyrics, publishToLrclib, PublishError, sha256Hex, toPlainLyrics, toSyncedLyrics } from '../lrclib-publish'
import { showDeleteConfirm } from './confirm-dialog'
import { showBanner, showToast } from './toast'
import { uiState } from './state'
import { t } from '../i18n'
import { dwarn } from '../log'

// Значок «облако со стрелкой вверх» для кнопки публикации и баннера.
export const ICON_PUBLISH =
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7.5 18.5h-1a4 4 0 0 1-.6-7.96A5.5 5.5 0 0 1 16.6 9a3.75 3.75 0 0 1 .9 7.4"/><path d="M12 20v-7.5M9 15l3-3 3 3"/></svg>'

export const ICON_PUBLISHED =
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7.5 18.5h-1a4 4 0 0 1-.6-7.96A5.5 5.5 0 0 1 16.6 9a3.75 3.75 0 0 1 .9 7.4"/><path d="M9 15.5l2.2 2.2 4-4.2"/></svg>'

// Занято с первого нажатия кнопки и до конца публикации. Три состояния:
//  • checking — проверяем, есть ли текст у песни в LRCLIB (ждём ответ);
//  • confirming — открыто окно подтверждения; если его закрыли снаружи (Esc, закрытие окна HokenSync), оно уже не открыто, и
//    кнопка освобождается сама (onCancel в этом случае не вызывается);
//  • publishing — идёт отправка.
let publishing = false
let checking = false
let confirming = false

export function isPublishing(): boolean {
    return publishing || checking || (confirming && uiState.deleteConfirmOpen)
}

// Длительность и альбом: из самого текста, а если их там нет — у песни, которая сейчас играет (если это она).
function resolveTrackInfo(saved: SavedLyrics): { duration?: number; album: string } {
    const current = uiState.currentTrack
    const isCurrent = Boolean(
        current && current.title.trim().toLowerCase() === saved.title.trim().toLowerCase() &&
            current.artist.trim().toLowerCase() === saved.artist.trim().toLowerCase(),
    )
    const duration = saved.duration ?? (isCurrent ? current?.duration : undefined)
    // У синглов альбома часто нет: тогда, как принято в LRCLIB, альбом называется как песня.
    const album = (saved.album || (isCurrent ? current?.albumName : '') || saved.title).trim()

    return { duration: typeof duration === 'number' && Number.isFinite(duration) && duration > 0 ? duration : undefined, album }
}

// Кнопка «Опубликовать в LRCLIB» в «Мои тексты». onPublished — обновить список (значок «опубликован»).
export async function askPublish(saved: SavedLyrics, onPublished: () => void): Promise<void> {
    if (isPublishing()) {
        showToast('Публикация уже идёт', 'info', t('Дождись, пока закончится текущая публикация.'))
        return
    }

    const { duration, album } = resolveTrackInfo(saved)

    if (!duration) {
        showToast(
            'Неизвестна длительность песни',
            'warning',
            t('LRCLIB без неё текст не примет. Включи эту песню в плеере и открой HokenSync — длительность подхватится.'),
        )
        return
    }

    const synced = toSyncedLyrics(saved.lrc)
    const plain = toPlainLyrics(saved.lrc)
    const lines = plain.split('\n').filter(Boolean).length

    if (!lines) {
        showToast('Нечего публиковать', 'warning', t('В тексте нет строк с таймкодами.'))
        return
    }

    // Проверка таймкодов: ошибки (метки не по порядку или за концом песни) не дают опубликовать, мелочи только показываем в окне.
    const timing = describeTiming(synced, duration)

    if (timing.errors.length) {
        showToast('Исправь таймкоды', 'warning', timing.errors.join(' '))
        return
    }

    // Слова уходят вместе с LRC (Lyricsfile). Если слова ни к одной строке не подключились, публикуется только LRC.
    const wordsPlan =
        savedKind(saved) === 'word' && saved.words?.length
            ? buildLyricsfile({ title: saved.title, artist: saved.artist, album, duration, synced, plain, words: saved.words })
            : null
    const hashLrc = sha256Hex(synced)
    const hashWords = wordsPlan ? sha256Hex(`${synced}\n#words\n${wordsPlan.yaml}`) : null
    const name = `${saved.artist} — ${saved.title}`
    const published = getPublishedMark(saved.artist, saved.title)

    // Ровно такой текст уже уходил: второй раз его публиковать нечего, удалить опубликованное нельзя.
    if (published?.lrcHash && published.lrcHash === (hashWords ?? hashLrc)) {
        showToast(
            'Этот текст уже опубликован',
            'info',
            t('Ты отправлял ровно такой текст {date}. Поправь его, если хочешь опубликовать заново.', {
                date: new Date(published.publishedAt).toLocaleDateString(),
            }),
        )
        return
    }

    // Занимаем сразу: пока ждём ответ LRCLIB, второе нажатие ничего не делает.
    checking = true

    // Есть ли у песни текст в LRCLIB — коротко проверяем, чтобы предупредить. Не получилось — не мешаем публикации.
    let existing: boolean | null = null

    try {
        existing = await hasLrclibSyncedLyrics({ title: saved.title, artist: saved.artist, album, duration })
    } finally {
        checking = false
    }

    const notes: string[] = []

    if (published) {
        const date = new Date(published.publishedAt).toLocaleDateString()

        notes.push(
            published.lrcHash
                ? t('Ты уже публиковал этот текст {date}, с тех пор он изменился.', { date })
                : t('Ты уже публиковал этот текст {date}.', { date }),
        )
    }

    if (existing) notes.push(t('У песни в LRCLIB уже есть синхронизированный текст — твой добавится ещё одним вариантом.'))

    if (wordsPlan) {
        notes.push(t('Вместе со строками уйдут слова (размечены у {n} из {total} строк).', { n: wordsPlan.wordLines, total: wordsPlan.textLines }))
    } else if (savedKind(saved) === 'word') {
        notes.push(t('Слова к строкам подключить не получилось: уйдёт только LRC (строки с таймкодами).'))
    }

    notes.push(...timing.warnings)

    confirming = true

    const publishWith = (withWords: boolean): void => {
        void runPublish(saved, album, duration, withWords && hashWords ? hashWords : hashLrc, onPublished, withWords && wordsPlan ? saved.words : undefined)
    }

    showDeleteConfirm(
        () => publishWith(true),
        {
            title: t('Опубликовать в LRCLIB?'),
            descriptionBefore: t('Текст песни '),
            highlightedText: name,
            descriptionAfter:
                t(' (альбом «{album}», {duration}, строк: {lines}) станет доступен всем на lrclib.net. Удалить или изменить его потом будет нельзя.', {
                    album,
                    duration: formatTime(duration).replace(/\.\d+$/, ''),
                    lines: String(lines),
                }) + (notes.length ? ` ${notes.join(' ')}` : ''),
            icon: '🌍',
            countdownSeconds: 3,
            confirmLabel: wordsPlan ? t('Со словами') : t('Опубликовать'),
            confirmTone: 'primary',
            // Для WORD есть вторая кнопка: опубликовать только строки, без слов.
            ...(wordsPlan ? { discardLabel: t('Только LRC'), onDiscard: () => publishWith(false) } : {}),
            onCancel: () => {
                confirming = false
            },
        },
    )
}

async function runPublish(saved: SavedLyrics, album: string, duration: number, hash: string, onPublished: () => void, words?: SavedLyrics['words']): Promise<void> {
    confirming = false
    publishing = true

    const controller = new AbortController()

    // Баннер сверху живёт отдельно от окна: публикация доходит до конца, даже если окно закрыли.
    const banner = showBanner({
        title: t('Публикую в LRCLIB…'),
        description: t('Получаю задачу от сервера'),
        icon: ICON_PUBLISH,
        tone: 'info',
        action: { label: 'Отмена', onClick: () => controller.abort() },
    })

    try {
        await publishToLrclib(
            { title: saved.title, artist: saved.artist, album, duration, lrc: saved.lrc, words },
            (progress) => {
                if (progress.stage === 'challenge') banner.update({ description: t('Получаю задачу от сервера') })
                if (progress.stage === 'solving') {
                    const thousands = Math.round((progress.attempts ?? 0) / 1000)
                    banner.update({
                        description: thousands
                            ? t('Решаю задачу защиты от спама: проверено {count} тыс. вариантов', { count: thousands.toLocaleString() })
                            : t('Решаю задачу защиты от спама'),
                    })
                }
                // Отправку уже не отменяем: сервер может принять текст, а мы решим, что отменили.
                if (progress.stage === 'sending') banner.update({ description: t('Отправляю текст'), action: null })
            },
            controller.signal,
        )

        setPublishedMark(saved.artist, saved.title, { publishedAt: Date.now(), lrcLength: saved.lrc.length, lrcHash: hash })
        banner.close()
        showToast('Опубликовано в LRCLIB', 'success', t('Текст «{title}» теперь доступен всем.', { title: saved.title }))
        onPublished()
    } catch (error) {
        banner.close()

        if (controller.signal.aborted) {
            showToast('Публикация отменена', 'info', t('Текст в LRCLIB не отправлен.'))

            return
        }

        dwarn('[HokenSync PUBLISH] Не удалось опубликовать:', error)

        // Отправку блокирует CORS: кладём текст в буфер, чтобы его можно было опубликовать через LRCGET.
        if (error instanceof PublishError && error.kind === 'blocked') {
            const copied = navigator.clipboard?.writeText
                ? await navigator.clipboard.writeText(saved.lrc).then(() => true, () => false)
                : false

            showToast(
                'LRCLIB заблокировал отправку',
                'warning',
                copied
                    ? t('Это ограничение LRCLIB, а не интернета. Текст с таймкодами скопирован — его можно опубликовать через LRCGET.')
                    : error.message,
            )
            return
        }

        showToast(
            'Не удалось опубликовать',
            'error',
            error instanceof PublishError ? error.message : t('Неизвестная ошибка.'),
        )
    } finally {
        publishing = false
    }
}
