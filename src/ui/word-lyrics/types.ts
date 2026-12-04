// Пословная подсветка строки. Всё время в миллисекундах от начала песни.

export type LineState = 'pending' | 'active' | 'done'

// Яркость строки, которая не звучит (звучащая — 1). Тот же уровень у цвета неспетых слов в CSS: поэтому в момент, когда
// строка начинает звучать, цвет не прыгает.
export const LINE_DIM = 0.42

export interface LyricWord {
    el: HTMLElement
    start: number
    end: number
    // Текущие (сглаженные) значения подъёма и свечения, 0…1.
    lift: number
    glow: number
}

export interface LyricWordLine {
    lineEl: HTMLElement
    start: number
    end: number
    words: LyricWord[]
    state?: LineState
    // После окончания строки подъём и свечение слов ещё плавно возвращаются к нулю.
    settling: boolean
    // Текущая яркость строки (LINE_DIM…1): её ведёт animator, а не CSS-переходы, чтобы затухание было плавным всегда.
    opacity: number
}
