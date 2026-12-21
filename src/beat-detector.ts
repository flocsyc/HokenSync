// Детектор ударов баса для «пульса под бит». Чистая логика без DOM и Web Audio — её можно проверить отдельно.
//
// Как работает:
//  1) из куска звука (≈20 мс) берём только частоты бочки и баса (40–110 Гц) и их долю во всём звуке;
//  2) удар — это резкий рост громкости низов за последние кадры, а не просто «громко»:
//     поэтому сплошной бас не держит пульс включённым, а каждый удар бочки срабатывает одинаково;
//  3) порог сам подстраивается под трек: среднее + разброс роста за последние 1,5 с.

const WINDOW_MS = 1500 // по этому окну считаем средний рост и разброс
const RISE_FRAMES = 2 // рост считаем от минимума за последние кадры (≈33 мс)
const THRESHOLD_K = 1.5 // во сколько разбросов рост должен превышать средний
const MIN_RISE = 0.035 // меньший рост — не удар, даже в очень тихом треке
const MIN_LEVEL = 0.002 // ниже — тишина
const MIN_GAP_MS = 200 // не чаще 300 ударов в минуту
const BEAT_RATIO = 0.6 // удар — если рост хотя бы 60% от прошлых ударов
const MID_RATIO = 0.6 // у бочки растут почти только низы; у ноты пианино/гитары нижняя середина (гармоники) растёт не меньше низов
const PEAK_MS = 50 // пик удара ищем в первые 50 мс
const DECAY_MS = 140 // через столько проверяем, затух ли звук
const DECAY_RATIO = 0.7 // бочка за 140 мс стихает сильнее; нота пианино/гитары тянется
const DRUMS_HOLD_MS = 6000 // если так долго не было бочки — снова ждём, когда вступят барабаны
const MIN_SHARE = 0.45 // удар — только если низы заметны во всём звуке (пианино и гитара без баса не считаются)

// Низы считаем не фильтром, а «узким микрофоном» на частоты бочки и баса (40–110 Гц):
// кусок звука умножаем на окно Ханна и меряем амплитуду на нескольких частотах (алгоритм Гёрцеля).
// Простой фильтр нижних частот пропускал заметную часть пианино и гитары (200–400 Гц ослаблялись
// всего в 3–5 раз), и на вступлениях без баса обложка дёргалась. Тут всё выше ~170 Гц почти не слышно.
type BassKit = { window: Float32Array; coeffs: Float64Array; sumW2: number; scale: number }
const kits = new Map<string, BassKit>()

function goertzelSum(samples: ArrayLike<number>, kit: BassKit): { bands: number; full: number } {
    let full = 0
    let bands = 0
    const n = kit.window.length

    for (const coeff of kit.coeffs) {
        let s1 = 0
        let s2 = 0
        for (let index = 0; index < n; index++) {
            const s0 = (samples[index] ?? 0) * kit.window[index]! + coeff * s1 - s2
            s2 = s1
            s1 = s0
        }
        bands += s1 * s1 + s2 * s2 - coeff * s1 * s2
    }
    for (let index = 0; index < n; index++) {
        const value = (samples[index] ?? 0) * kit.window[index]!
        full += value * value
    }

    return { bands, full }
}

function bassKit(length: number, sampleRate: number, fromHz: number, toHz: number): BassKit {
    const key = `${length}:${sampleRate}:${fromHz}:${toHz}`
    const cached = kits.get(key)
    if (cached) return cached

    const window = new Float32Array(length)
    let sumW2 = 0
    for (let index = 0; index < length; index++) {
        window[index] = 0.5 - 0.5 * Math.cos((2 * Math.PI * index) / (length - 1))
        sumW2 += window[index]! * window[index]!
    }

    // Частоты замера — через полшага спектра, чтобы между ними не было «дыр».
    const step = sampleRate / length / 2
    const freqs: number[] = []
    for (let hz = fromHz; hz <= toHz + 0.01; hz += step) freqs.push(hz)
    if (freqs.length === 1 && toHz > fromHz) freqs.push(toHz)
    const coeffs = Float64Array.from(freqs, (hz) => 2 * Math.cos((2 * Math.PI * hz) / sampleRate))

    const kit: BassKit = { window, coeffs, sumW2, scale: 1 }

    // Калибровка: чистый тон внутри полосы должен дать bass ≈ full (доля низов = 1).
    let ratio = 0
    let count = 0
    for (const hz of [fromHz + (toHz - fromHz) * 0.25, (fromHz + toHz) / 2, fromHz + (toHz - fromHz) * 0.75]) {
        for (const phase of [0, Math.PI / 2]) {
            const tone = Float32Array.from({ length }, (_, index) => Math.sin((2 * Math.PI * hz * index) / sampleRate + phase))
            const { bands, full } = goertzelSum(tone, kit)
            if (bands > 0) { ratio += full / bands; count++ }
        }
    }
    kit.scale = count ? ratio / count : 1
    kits.set(key, kit)

    return kit
}

export type BassReading = {
    bass: number // громкость низов 40–110 Гц (RMS)
    mid: number // громкость нижней середины 160–420 Гц (тут гармоники пианино и гитары)
    full: number // громкость всего звука (RMS)
    share: number // доля низов 0…1: у бочки высокая, у пианино и гитары низкая
}

export function analyzeBass(samples: ArrayLike<number>, sampleRate: number): BassReading {
    if (samples.length < 64 || !(sampleRate > 0)) return { bass: 0, mid: 0, full: 0, share: 0 }

    const low = bassKit(samples.length, sampleRate, 40, 110)
    const middle = bassKit(samples.length, sampleRate, 160, 420)
    const { bands, full } = goertzelSum(samples, low)
    const bass = Math.sqrt(Math.max(0, (bands * low.scale) / low.sumW2))
    const mid = Math.sqrt(Math.max(0, (goertzelSum(samples, middle).bands * middle.scale) / middle.sumW2))
    const all = Math.sqrt(full / low.sumW2)

    return { bass, mid, full: all, share: all > 0 ? Math.min(1, bass / all) : 0 }
}

// Для совместимости: только громкость низов.
export function bassRms(samples: ArrayLike<number>, sampleRate: number): number {
    return analyzeBass(samples, sampleRate).bass
}

export type BeatDetectorOptions = {
    riseFrames?: number
    thresholdK?: number
    minRise?: number
    minGapMs?: number
    beatRatio?: number
    minShare?: number
    midRatio?: number
}

export class BeatDetector {
    private readonly riseFrames: number
    private readonly thresholdK: number
    private readonly minRise: number
    private readonly minGapMs: number
    private readonly beatRatio: number
    private readonly minShare: number
    private readonly midRatio: number
    // Линейные громкости низов и нижней середины за последние кадры: рост считаем в амплитуде, а не в логарифме.
    // В логарифме короткий щелчок бочки в середине казался «нотой», и на плотном басе настоящие удары отбрасывались.
    private recentBassLinear: number[] = []
    private recentMidLinear: number[] = []
    // Проверка «барабан или нота»: удар бочки быстро затухает, низкая нота пианино или гитары звучит дальше.
    // Пока в треке не слышно барабанов (вступление, брейк), пульс молчит.
    private candidates: Array<{ time: number; peak: number; base: number }> = []
    private drumScore = 0
    private lastDrum = Number.NEGATIVE_INFINITY
    private beatRise = 0 // типичный рост на настоящих ударах этого трека
    private startedAt = Number.NaN
    private recent: number[] = []
    private rises: Array<{ time: number; value: number }> = []
    private lastBeat = Number.NEGATIVE_INFINITY

    constructor(options: BeatDetectorOptions = {}) {
        this.riseFrames = options.riseFrames ?? RISE_FRAMES
        this.thresholdK = options.thresholdK ?? THRESHOLD_K
        this.minRise = options.minRise ?? MIN_RISE
        this.minGapMs = options.minGapMs ?? MIN_GAP_MS
        this.beatRatio = options.beatRatio ?? BEAT_RATIO
        this.minShare = options.minShare ?? MIN_SHARE
        this.midRatio = options.midRatio ?? MID_RATIO
    }

    // Возвращает силу удара 0…1 (0 — удара нет).
    // share — доля низов во всём звуке (0…1), mid — громкость 160–420 Гц.
    // Если их не передали (запасные источники), проверки пропускаем.
    push(level: number, now: number, share = 1, mid = Number.NaN): number {
        const energy = Math.log1p(Math.max(0, level) * 40)
        const floor = this.recent.length ? Math.min(...this.recent) : energy

        this.recent.push(energy)
        if (this.recent.length > this.riseFrames) this.recent.shift()

        const rise = Math.max(0, energy - floor)

        // Рост в амплитуде: насколько выросли низы и насколько — нижняя середина (над минимумом последних кадров).
        const bassFloor = this.recentBassLinear.length ? Math.min(...this.recentBassLinear) : level
        this.recentBassLinear.push(level)
        if (this.recentBassLinear.length > this.riseFrames) this.recentBassLinear.shift()
        const bassGrowth = Math.max(0, level - bassFloor)

        let midGrowth = 0
        if (Number.isFinite(mid)) {
            const midFloor = this.recentMidLinear.length ? Math.min(...this.recentMidLinear) : mid
            this.recentMidLinear.push(mid)
            if (this.recentMidLinear.length > this.riseFrames) this.recentMidLinear.shift()
            midGrowth = Math.max(0, mid - midFloor)
        }
        this.beatRise *= 0.997 // если удары стали тише — порог за ними опускается (~5 с)

        this.rises.push({ time: now, value: rise })
        while (this.rises.length && this.rises[0]!.time < now - WINDOW_MS) this.rises.shift()

        let mean = 0
        for (const item of this.rises) mean += item.value
        mean /= this.rises.length

        let spread = 0
        for (const item of this.rises) spread += (item.value - mean) ** 2
        spread = Math.sqrt(spread / this.rises.length)

        // Два порога: выше обычного «шевеления» баса и сопоставимо с прошлыми ударами.
        // Так смена ноты в басе не считается ударом, а тихая часть трека не теряет удары.
        const threshold = Math.max(this.minRise, mean + this.thresholdK * spread, this.beatRise * this.beatRatio)

        this.checkCandidates(level, now)

        if (Number.isNaN(this.startedAt)) this.startedAt = now
        // Первые полсекунды только слушаем: порогу нужно набрать статистику трека.
        if (now - this.startedAt < 500) return 0
        if (level < MIN_LEVEL || rise <= threshold || now - this.lastBeat < this.minGapMs) return 0
        // Не бочка: низов мало во всём звуке или вместе с ними так же выросли гармоники (нота пианино, гитары).
        if (share < this.minShare || midGrowth > bassGrowth * this.midRatio) return 0

        this.candidates.push({ time: now, peak: level, base: Math.expm1(floor) / 40 })
        if (this.candidates.length > 8) this.candidates.shift()
        // Барабанов ещё не было (или давно): запоминаем удар, но не пульсируем.
        if (!this.drumsPlaying(now)) {
            this.lastBeat = now
            return 0
        }

        this.lastBeat = now
        this.beatRise = this.beatRise ? this.beatRise * 0.75 + rise * 0.25 : rise

        return Math.min(1, 0.65 + (rise / threshold - 1) * 0.35)
    }

    private drumsPlaying(now: number): boolean {
        return this.drumScore >= 0.6 && now - this.lastDrum < DRUMS_HOLD_MS
    }

    private checkCandidates(level: number, now: number): void {
        for (const candidate of this.candidates) {
            if (now - candidate.time <= PEAK_MS) candidate.peak = Math.max(candidate.peak, level)
        }
        while (this.candidates.length && now - this.candidates[0]!.time >= DECAY_MS) {
            const candidate = this.candidates.shift()!
            // Считаем от уровня до удара: бочка поверх сплошного баса тоже быстро возвращается к нему.
            const drum = level - candidate.base < (candidate.peak - candidate.base) * DECAY_RATIO
            this.drumScore = Math.min(1, Math.max(0, this.drumScore + (drum ? 0.34 : -0.15)))
            if (drum) this.lastDrum = now
        }
    }

    reset(): void {
        this.candidates = []
        this.drumScore = 0
        this.lastDrum = Number.NEGATIVE_INFINITY
        this.recent = []
        this.recentBassLinear = []
        this.recentMidLinear = []
        this.rises = []
        this.lastBeat = Number.NEGATIVE_INFINITY
        this.startedAt = Number.NaN
        this.beatRise = 0
    }
}

// «Энергия»: плавно следует за громкостью трека. Границы «тихо» и «громко» подстраиваются
// под трек за несколько секунд, поэтому и тихая, и громкая песня «дышит» одинаково. Вернёт 0…1.
export class EnergyFollower {
    private low = Number.NaN
    private high = Number.NaN
    private envelope = 0
    private gate: number

    constructor(gate = 0.35) {
        this.gate = gate
    }

    setGate(gate: number): void {
        this.gate = Math.min(0.8, Math.max(0.05, gate))
    }

    push(level: number, elapsedMs: number): number {
        const energy = Math.log1p(Math.max(0, level) * 40)

        if (Number.isNaN(this.low)) {
            this.low = energy
            this.high = energy + 0.05
        }

        const adapt = 1 - Math.exp(-elapsedMs / 4000)
        this.high = energy > this.high ? energy : this.high + (energy - this.high) * adapt
        this.low = energy < this.low ? energy : this.low + (energy - this.low) * adapt

        const norm = Math.min(1, Math.max(0, (energy - this.low) / Math.max(0.04, this.high - this.low)))
        const target = level < MIN_LEVEL ? 0 : Math.max(0, (norm - this.gate) / (1 - this.gate))
        // Быстро растёт на громком, мягко опускается.
        const tau = target > this.envelope ? 35 : 240
        this.envelope += (target - this.envelope) * (1 - Math.exp(-elapsedMs / tau))

        return this.envelope
    }

    reset(): void {
        this.low = Number.NaN
        this.high = Number.NaN
        this.envelope = 0
    }
}

// «Всплески»: резкий рост громкости всего, что выше баса (малый барабан, хлопки, атака гитары и голоса).
// Порог — среднее «шевеление» за последнюю секунду плюс k разбросов. Вернёт силу удара 0…1.
export class OnsetDetector {
    private recent: number[] = []
    private rises: Array<{ time: number; value: number }> = []
    private last = Number.NEGATIVE_INFINITY
    private startedAt = Number.NaN
    private readonly k: number

    constructor(k = 1.6) {
        this.k = k
    }

    push(level: number, now: number): number {
        const energy = Math.log1p(Math.max(0, level) * 40)
        const floor = this.recent.length ? Math.min(...this.recent) : energy

        this.recent.push(energy)
        if (this.recent.length > 2) this.recent.shift()

        const rise = Math.max(0, energy - floor)

        this.rises.push({ time: now, value: rise })
        while (this.rises.length && this.rises[0]!.time < now - 1000) this.rises.shift()

        let mean = 0
        for (const item of this.rises) mean += item.value
        mean /= this.rises.length

        let spread = 0
        for (const item of this.rises) spread += (item.value - mean) ** 2
        spread = Math.sqrt(spread / this.rises.length)

        const threshold = Math.max(0.03, mean + this.k * spread)

        if (Number.isNaN(this.startedAt)) this.startedAt = now
        if (now - this.startedAt < 400) return 0
        if (level < MIN_LEVEL || rise <= threshold || now - this.last < 110) return 0

        this.last = now

        return Math.min(1, 0.55 + (rise / threshold - 1) * 0.45)
    }

    reset(): void {
        this.recent = []
        this.rises = []
        this.last = Number.NEGATIVE_INFINITY
        this.startedAt = Number.NaN
    }
}
