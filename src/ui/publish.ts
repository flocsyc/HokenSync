import { getPublishedMark, setPublishedMark, type SavedLyrics } from '../storage'
import { formatTime } from '../lyrics'
import { hasLrclibSyncedLyrics, publishToLrclib, PublishError, toPlainLyrics } from '../lrclib-publish'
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

let publishing = false

export function isPublishing(): boolean {
    return publishing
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
    if (publishing) {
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

    const lines = toPlainLyrics(saved.lrc).split('\n').filter(Boolean).length

    if (!lines) {
        showToast('Нечего публиковать', 'warning', t('В тексте нет строк с таймкодами.'))
        return
    }

    const name = `${saved.artist} — ${saved.title}`
    const published = getPublishedMark(saved.artist, saved.title)

    // Есть ли у песни текст в LRCLIB — коротко проверяем, чтобы предупредить. Не получилось — не мешаем публикации.
    const existing = await hasLrclibSyncedLyrics({ title: saved.title, artist: saved.artist, album, duration })

    const notes: string[] = []

    if (published) notes.push(t('Ты уже публиковал этот текст {date}.', { date: new Date(published.publishedAt).toLocaleDateString() }))
    if (existing) notes.push(t('У песни в LRCLIB уже есть синхронизированный текст — твой добавится ещё одним вариантом.'))

    showDeleteConfirm(
        () => void runPublish(saved, album, duration, onPublished),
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
            confirmLabel: t('Опубликовать'),
            confirmTone: 'primary',
        },
    )
}

async function runPublish(saved: SavedLyrics, album: string, duration: number, onPublished: () => void): Promise<void> {
    publishing = true

    // Баннер сверху живёт отдельно от окна: публикация доходит до конца, даже если окно закрыли.
    const banner = showBanner({
        title: t('Публикую в LRCLIB…'),
        description: t('Получаю задачу от сервера'),
        icon: ICON_PUBLISH,
        tone: 'info',
    })

    try {
        await publishToLrclib(
            { title: saved.title, artist: saved.artist, album, duration, lrc: saved.lrc },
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
                if (progress.stage === 'sending') banner.update({ description: t('Отправляю текст') })
            },
        )

        setPublishedMark(saved.artist, saved.title, { publishedAt: Date.now(), lrcLength: saved.lrc.length })
        banner.close()
        showToast('Опубликовано в LRCLIB', 'success', t('Текст «{title}» теперь доступен всем.', { title: saved.title }))
        onPublished()
    } catch (error) {
        banner.close()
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
