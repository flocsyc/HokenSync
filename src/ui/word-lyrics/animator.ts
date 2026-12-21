// Ведёт подсветку слов по ходу пения.
//
// Звучащая строка: каждое слово заливается слева направо ровно за время своего звучания (переменная --fill), в начале слова
// оно коротко «подпрыгивает» и слегка светится (--lift, --glow). Подъём и свечение берутся с плавной горки и дополнительно
// сглаживаются экспоненциально, чтобы не дёргались от кадра к кадру. Когда строка допета, она сразу и плавно тускнеет
// (прозрачность строки меняет CSS), а подъём и свечение слов затухают сами.
import { LINE_DIM, type LineState, type LyricWord, type LyricWordLine } from './types'

// Постоянные времени сглаживания, мс: подъём вверх быстрее, возврат спокойнее.
const RISE_TAU_MS = 70
const FALL_TAU_MS = 190
// Какая доля слова уходит на подъём (остальное — возврат).
const RISE_PART = 0.28
// Подъём слова играет не короче этого времени, даже если слово звучит быстрее: иначе у коротких слов сглаживание не успевает
// довести подъём и свечение до полного значения (у слова в 100 мс получалось ~40% от нормы), и они почти не двигались.
const LIFT_MIN_MS = 600
// Значения ниже этого считаем нулём и перестаём писать в DOM.
const REST = 0.004
// Яркость строки. Допетая строка начинает тускнеть сразу после последнего слова и плавно, за FADE_MS, доходит до
// LINE_DIM (кривая без скачка: сначала заметно быстрее, к концу медленнее); загорается строка быстро. Яркость считается здесь, а не CSS-переходами: переходы можно отключить настройкой
// «Отключить анимации» или перебить стилями, и затухание превращалось в рывок.
const FADE_MS = 550
const BRIGHTEN_TAU_MS = 90
const DIM_TAU_MS = 160

function smooth(t: number): number {
    return t * t * (3 - 2 * t)
}

// Спад яркости: начинается сразу (без «зависания» в начале, как у smooth), к концу замедляется.
function fadeCurve(t: number): number {
    return Math.sin((Math.min(Math.max(t, 0), 1) * Math.PI) / 2)
}

// Горка: быстрый подъём в начале слова и плавный спад к его концу (0…1).
export function bump(progress: number): number {
    const p = Math.min(Math.max(progress, 0), 1)
    const up = smooth(Math.min(1, p / RISE_PART))
    const down = smooth(Math.max(0, (p - RISE_PART) / (1 - RISE_PART)))

    return up * (1 - down)
}

export function lineStateAt(position: number, start: number, end: number): LineState {
    if (position < start) return 'pending'
    if (position >= end) return 'done'

    return 'active'
}

function wordProgress(position: number, word: LyricWord): number {
    if (position <= word.start) return 0
    if (position >= word.end) return 1

    return (position - word.start) / Math.max(1, word.end - word.start)
}

function follow(current: number, target: number, dt: number, tauMs?: number): number {
    const tau = tauMs ?? (target > current ? RISE_TAU_MS : FALL_TAU_MS)

    return current + (target - current) * (1 - Math.exp(-(dt * 1000) / tau))
}

function write(word: LyricWord, name: string, value: number): void {
    const text = value.toFixed(3)

    if (word.el.dataset[name] !== text) {
        word.el.dataset[name] = text
        word.el.style.setProperty(`--${name}`, text)
    }
}

function setClass(el: HTMLElement, name: string, on: boolean): void {
    if (el.classList.contains(name) !== on) el.classList.toggle(name, on)
}

export class WordLyricsAnimator {
    private readonly now: () => number
    private readonly instant: () => boolean
    private last: number

    // instant: true — анимации отключены настройкой, яркость меняется сразу.
    constructor(now: () => number = () => performance.now(), instant: () => boolean = () => false) {
        this.now = now
        this.instant = instant
        this.last = now()
    }

    // lines — строки с пословной разметкой (null у остальных), positionMs — позиция песни в миллисекундах.
    frame(lines: Array<LyricWordLine | null | undefined>, positionMs: number): void {
        const now = this.now()
        const dt = Math.max(0, now - this.last) / 1000

        this.last = now

        for (const line of lines) {
            if (!line || !line.lineEl.isConnected) continue

            const state = lineStateAt(positionMs, line.start, line.end)

            if (line.state !== state) {
                line.state = state
                line.settling = true
                setClass(line.lineEl, 'hs-wl-pending', state === 'pending')
                setClass(line.lineEl, 'hs-wl-active', state === 'active')
                setClass(line.lineEl, 'hs-wl-done', state === 'done')

                // Не звучащая строка залита целиком (она просто приглушена целиком); звучащая начнёт заливаться с нуля.
                for (const word of line.words) write(word, 'fill', state === 'active' ? 0 : 1)
            }

            // Последние короткие слова строки доигрывают подъём и после её конца (не дольше LIFT_MIN_MS).
            const lifting = state === 'active' || (state === 'done' && positionMs - line.end < LIFT_MIN_MS)

            if (lifting) {
                this.animate(line, positionMs, dt)
                line.settling = true
            } else if (line.settling) line.settling = this.relax(line, dt)

            this.fade(line, state, positionMs, dt)
        }
    }

    // Яркость строки: звучит — 1, ещё не началась — LINE_DIM, допета — сразу плавно тускнеет.
    private fade(line: LyricWordLine, state: LineState, position: number, dt: number): void {
        const snap = this.instant()

        if (state === 'active') {
            line.opacity = snap ? 1 : follow(line.opacity, 1, dt, BRIGHTEN_TAU_MS)
        } else if (state === 'pending') {
            line.opacity = snap ? LINE_DIM : follow(line.opacity, LINE_DIM, dt, DIM_TAU_MS)
        } else {
            const since = position - line.end

            if (snap || since >= FADE_MS) {
                line.opacity = LINE_DIM
            } else {
                // min: после перемотки строка не вспыхивает заново, а остаётся приглушённой.
                line.opacity = Math.min(line.opacity, 1 - (1 - LINE_DIM) * fadeCurve(since / FADE_MS))
            }
        }

        const text = line.opacity.toFixed(3)

        if (line.lineEl.dataset.wlo !== text) {
            line.lineEl.dataset.wlo = text
            line.lineEl.style.setProperty('--wl-opacity', text)
        }
    }

    private animate(line: LyricWordLine, position: number, dt: number): void {
        for (const word of line.words) {
            const progress = wordProgress(position, word)
            const liftSpan = Math.max(word.end - word.start, LIFT_MIN_MS)
            const inside = position >= word.start && position < word.start + liftSpan
            const target = inside ? bump((position - word.start) / liftSpan) : 0

            word.lift = follow(word.lift, target, dt)
            word.glow = follow(word.glow, target, dt)

            write(word, 'fill', progress)
            write(word, 'lift', word.lift)
            write(word, 'glow', word.glow)
        }
    }

    // Строка не звучит: подъём и свечение слов затухают. true — ещё не успокоились.
    private relax(line: LyricWordLine, dt: number): boolean {
        let moving = false

        for (const word of line.words) {
            if (word.lift < REST && word.glow < REST && word.el.dataset.lift === '0.000') continue

            word.lift = follow(word.lift, 0, dt)
            word.glow = follow(word.glow, 0, dt)

            if (word.lift < REST && word.glow < REST) {
                word.lift = 0
                word.glow = 0
            } else {
                moving = true
            }

            write(word, 'lift', word.lift)
            write(word, 'glow', word.glow)
        }

        return moving
    }
}
