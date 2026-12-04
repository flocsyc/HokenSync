// Пульс под бит: на странице текста HokenSync обложка резко увеличивается на ударе баса
// и плавно возвращается к своему размеру — как у звуковых визуализаторов. Текст не двигается.
// Масштаб ставим прямо обложке (style.scale), а не переменной на <html>: переменная на корне
// заставляла браузер пересчитывать стили всей страницы каждый кадр — отсюда падение FPS.
// Удары ищет beat-detector.ts по несглаженному звуку (волне), а не по сглаженному спектру.
// Звук слушаем тремя способами, сам звук никуда не перенаправляется:
//  0) анализатор PulseSync (getWaveAnalyser) — основной, работает с нативным звуком ЯМ;
//  1) отвод от звукового графа Яндекс Музыки;
//  2) копия потока из <audio> плеера (captureStream).
// Работает, пока открыта страница текста, родной полный экран Яндекс Музыки или виден фон из обложки и включены «Оформление HokenSync» и «Пульсация под музыку».

import { getWaveAnalyser, type WaveAnalyser } from '@pulsesync/addon-sdk'

import { BeatDetector, EnergyFollower, OnsetDetector, analyzeBass, type BassReading } from './beat-detector'
import { getHokenSettings, type HokenSettings } from './hoken-settings'
import { dwarn, dlog } from './log'

const NO_SOUND: BassReading = { bass: 0, mid: Number.NaN, full: 0, share: 1 }

const VIEW_ID = 'hokensync-lyrics-view'
const ATTRIBUTE = 'data-hokensync-beat'
const CHECK_MS = 500
// Форма пульса: удар не прыгает в полный размер за один кадр, а нарастает (~65 мс) и мягко возвращается (~0,6 с).
// Раньше размер вырастал мгновенно и за четверть секунды падал обратно, из-за чего пульс выглядел дёрганым.
const ATTACK_MS = 45 // за столько размер догоняет удар (постоянная нарастания)
const TARGET_RELEASE_MS = 210 // за столько сам «удар» затухает в e раз; размер плавно следует за ним
// Увеличение на сильном ударе при силе 5 из 10 (при 10 — вдвое больше). Пик чуть ниже этих значений (≈0,7 от них).
const COVER_SCALE = 0.07 // обложка на странице текста
const LINE_SCALE = 0.04 // текущая строка
const BACKGROUND_SCALE = 0.035 // фон из обложки
const FLUX_RELEASE_MS = 110 // «Всплески» частые — спадают быстрее
const BACKGROUND_ID = 'hokensync-cover-bg'
// Родной полный экран Яндекс Музыки (когда наша страница текста не открыта) — в нём пульсирует его обложка.
const FULLSCREEN_MODAL = '[data-test-id="FULLSCREEN_PLAYER_MODAL"], [class*="FullscreenPlayerDesktop_root"]'
const SILENCE_REPORT_MS = 4000
const LOG = '[HokenSync BEAT]'

type CapturableAudio = HTMLAudioElement & { captureStream?: () => MediaStream; mozCaptureStream?: () => MediaStream }
type Probe = { analyser: AnalyserNode; samples: Float32Array<ArrayBuffer>; context: BaseAudioContext }
type ConnectFn = (this: AudioNode, destination: AudioNode | AudioParam, output?: number, input?: number) => unknown

// --- Отвод от звукового графа Яндекс Музыки ---
const tapProbes = new Map<BaseAudioContext, Probe>()
const tappedNodes = new WeakSet<AudioNode>()
let originalConnect: ConnectFn | null = null

function makeProbe(context: BaseAudioContext): Probe {
    const analyser = context.createAnalyser()

    analyser.fftSize = 1024
    analyser.smoothingTimeConstant = 0.15

    return { analyser, samples: new Float32Array(new ArrayBuffer(analyser.fftSize * 4)), context }
}

function tapNode(node: AudioNode): void {
    if (!originalConnect || tappedNodes.has(node) || node instanceof AnalyserNode) return

    tappedNodes.add(node)

    try {
        let probe = tapProbes.get(node.context)

        if (!probe) {
            probe = makeProbe(node.context)
            tapProbes.set(node.context, probe)
        }

        originalConnect.call(node, probe.analyser)
    } catch {
        // узел из закрытого контекста — пропускаем
    }
}

// Ставится, только пока включена «Тема HokenSync» (см. check): всё, что Яндекс Музыка подключит к динамикам дальше,
// попадёт и в анализатор. Узлы, подключённые до включения темы, не отводятся; для них остаётся копия потока из <audio>.
function installTap(): void {
    if (originalConnect) return

    const proto = AudioNode.prototype as unknown as { connect: ConnectFn }
    const original = proto.connect

    originalConnect = original
    proto.connect = function (this: AudioNode, destination: AudioNode | AudioParam, output?: number, input?: number) {
        const result = original.call(this, destination, output, input)

        if (destination instanceof AudioDestinationNode) tapNode(this)

        return result
    } as ConnectFn
}

function uninstallTap(): void {
    if (!originalConnect) return

    ;(AudioNode.prototype as unknown as { connect: ConnectFn }).connect = originalConnect
    originalConnect = null
}

// --- Копия потока из <audio> ---
let context: AudioContext | null = null
let captureProbe: Probe | null = null
let source: MediaStreamAudioSourceNode | null = null
let element: CapturableAudio | null = null
let stream: MediaStream | null = null
let failed = new WeakSet<HTMLAudioElement>()

// Аудио, которые Яндекс Музыка запускала через play(): ловим и те, что не добавлены на страницу.
const seenMedia = new Set<WeakRef<HTMLAudioElement>>()
let originalPlay: (() => Promise<void>) | null = null

function rememberMedia(audio: HTMLAudioElement): void {
    for (const ref of seenMedia) {
        const item = ref.deref()

        if (!item) seenMedia.delete(ref)
        else if (item === audio) return
    }

    seenMedia.add(new WeakRef(audio))
    cachedAt = 0
}

function installPlayHook(): void {
    if (originalPlay) return

    const proto = HTMLMediaElement.prototype
    const original = proto.play

    originalPlay = original
    proto.play = function (this: HTMLMediaElement) {
        if (this instanceof HTMLAudioElement) rememberMedia(this)

        return original.call(this)
    }
}

function uninstallPlayHook(): void {
    if (!originalPlay) return

    HTMLMediaElement.prototype.play = originalPlay
    originalPlay = null
}

function propertyNames(value: object): string[] {
    const names = new Set<string>()
    let current: object | null = value

    for (let level = 0; current && current !== Object.prototype && level < 3; level++) {
        for (const name of Object.getOwnPropertyNames(current)) names.add(name)
        current = Object.getPrototypeOf(current) as object | null
    }

    names.delete('constructor')

    return Array.from(names)
}

// Ищем <audio> внутри состояния плеера на любой глубине (с ограничением, чтобы не тормозить).
function searchState(root: unknown, out: Set<HTMLAudioElement>): void {
    const visited = new WeakSet<object>()
    const queue: Array<{ value: unknown; depth: number }> = [{ value: root, depth: 0 }]
    let budget = 4000

    while (queue.length && budget-- > 0) {
        const { value, depth } = queue.shift()!

        if (!value || typeof value !== 'object') continue
        if (value instanceof HTMLAudioElement) {
            out.add(value)
            continue
        }
        if (value instanceof Node || value === window || visited.has(value)) continue

        visited.add(value)
        if (depth >= 7) continue

        const items = value instanceof Map ? Array.from(value.values()) : value instanceof Set ? Array.from(value) : null

        if (items) {
            items.forEach((item) => queue.push({ value: item, depth: depth + 1 }))
            continue
        }

        for (const name of propertyNames(value)) {
            try {
                const child = (value as Record<string, unknown>)[name]

                if (child && typeof child === 'object') queue.push({ value: child, depth: depth + 1 })
            } catch {
                // геттер упал — пропускаем
            }
        }
    }
}

let cachedAudio: HTMLAudioElement[] = []
let cachedAt = 0

function allAudio(): HTMLAudioElement[] {
    const now = performance.now()

    if (now - cachedAt < 2000 && cachedAudio.length) return cachedAudio

    const found = new Set<HTMLAudioElement>()

    for (const ref of seenMedia) {
        const item = ref.deref()

        if (item) found.add(item)
        else seenMedia.delete(ref)
    }

    try {
        searchState(window.sonataState, found)
    } catch {
        // состояние плеера недоступно
    }

    document.querySelectorAll('audio').forEach((audio) => found.add(audio))
    cachedAudio = Array.from(found)
    cachedAt = now

    return cachedAudio
}

// Играющее аудио — первым.
function currentAudio(): CapturableAudio | null {
    const all = allAudio()

    return all.find((audio) => !audio.paused && !audio.muted) ?? all.find((audio) => !audio.paused) ?? all[0] ?? null
}

function detachSource(): void {
    try {
        source?.disconnect()
    } catch {
        // уже отключён
    }

    source = null
}

function connectStreamTrack(): void {
    if (!context || !captureProbe || !stream) return

    const track = stream.getAudioTracks().find((item) => item.readyState === 'live')

    if (!track) return

    detachSource()
    source = context.createMediaStreamSource(new MediaStream([track]))
    source.connect(captureProbe.analyser)
    dlog(LOG, 'Звук плеера подключён.')
}

function onTrackAdded(): void {
    connectStreamTrack()
}

function releaseCapture(): void {
    detachSource()
    stream?.removeEventListener('addtrack', onTrackAdded)
    stream = null
    element = null
}

function ensureCapture(): void {
    const audio = currentAudio()

    if (!audio || failed.has(audio)) return
    if (audio === element && source) return

    releaseCapture()

    try {
        const capture = audio.captureStream ?? audio.mozCaptureStream

        if (typeof capture !== 'function') throw new Error('captureStream недоступен')

        context ??= new AudioContext()
        captureProbe ??= makeProbe(context)
        stream = capture.call(audio)
        element = audio
        stream.addEventListener('addtrack', onTrackAdded)
        connectStreamTrack()
    } catch (error) {
        failed.add(audio)
        releaseCapture()
        dwarn(LOG, 'Не удалось взять звук из плеера:', error)
    }
}

// Наш AudioContext может стартовать «на паузе», пока не было нажатия: тогда анализатор видит тишину.
function resumeContext(): void {
    if (context && context.state === 'suspended') void context.resume().catch(() => undefined)
}

// --- Анализ и пульс ---
let frame = 0
let detector = new BeatDetector()
let onset = new OnsetDetector()
const energy = new EnergyFollower()
let bassPulse = 0
let bassTarget = 0
let fluxPulse = 0
let energyPulse = 0
let tunedSensitivity = 5
let options: HokenSettings = getHokenSettings()
let lastFrameTime = 0
let startedAt = 0
let heardSignal = false
let silenceReported = false
let announced = false
let offReported = false

function bassOf(probe: Probe): BassReading {
    probe.analyser.getFloatTimeDomainData(probe.samples)

    return analyzeBass(probe.samples, probe.context.sampleRate)
}

// Запасной путь, если мост не отдаёт волну: низы 40–110 Гц, 160–420 Гц и весь звук из спектра (в линейной шкале).
function spectrumBass(analyser: WaveAnalyser): BassReading {
    const count = analyser.frequencyBinCount
    if (!waveBins || waveBins.length !== count) waveBins = new Uint8Array(new ArrayBuffer(count))
    analyser.getByteFrequencyData(waveBins)

    const hz = analyser.sampleRate / analyser.fftSize
    const range = analyser.maxDecibels - analyser.minDecibels
    const amp = (index: number) => {
        const value = waveBins![index] ?? 0
        return value > 0 ? Math.pow(10, (analyser.minDecibels + (value / 255) * range) / 20) : 0
    }
    const band = (fromHz: number, toHz: number) => {
        const from = Math.max(1, Math.round(fromHz / hz))
        const to = Math.min(count - 1, Math.max(from, Math.round(toHz / hz)))
        let sum = 0
        for (let index = from; index <= to; index++) sum += amp(index) ** 2
        return sum
    }

    const low = band(40, 110)
    const all = band(20, Math.min(16000, analyser.sampleRate / 2))
    if (low <= 0) return NO_SOUND

    return { bass: Math.sqrt(low), mid: Math.sqrt(band(160, 420)), full: Math.sqrt(all), share: all > 0 ? Math.min(1, Math.sqrt(low / all)) : 0 }
}

// Анализатор PulseSync. В новой ЯМ звук играет нативно (YASP), без <audio> и без Web Audio страницы,
// поэтому главный источник звука — мост мода PulseSync. Берём из него волну: спектр там сглажен,
// и слабые удары в нём тонули (из-за этого раньше то срабатывало, то нет).
let wave: WaveAnalyser | null = null
let waveSamples: Float32Array<ArrayBuffer> | null = null
let waveBins: Uint8Array<ArrayBuffer> | null = null
let waveStatus: 'не проверен' | 'есть' | 'недоступен' | 'нужен новый мод PulseSync' | 'ошибка' = 'не проверен'
let waveCheckedAt = 0
let waveAnnounced = false
let waveSource: 'волна' | 'спектр' = 'волна'

function waveBass(now: number): BassReading {
    if (!wave && waveStatus !== 'нужен новый мод PulseSync' && now - waveCheckedAt > 1000) {
        waveCheckedAt = now
        try {
            wave = getWaveAnalyser()
            waveStatus = wave ? 'есть' : 'недоступен'
        } catch (error) {
            waveStatus = String(error).includes('newer PulseSync mod') ? 'нужен новый мод PulseSync' : 'ошибка'
            if (waveStatus === 'ошибка') dwarn(LOG, 'Анализатор PulseSync не отвечает:', error)
        }
    }
    if (!wave) return NO_SOUND

    try {
        if (!wave.isAvailable()) return NO_SOUND

        const size = wave.fftSize
        if (!waveSamples || waveSamples.length !== size) waveSamples = new Float32Array(new ArrayBuffer(size * 4))
        wave.getFloatTimeDomainData(waveSamples)

        let reading = analyzeBass(waveSamples, wave.sampleRate)
        if (reading.bass === 0) {
            reading = spectrumBass(wave)
            if (reading.bass > 0) waveSource = 'спектр'
        } else {
            waveSource = 'волна'
        }

        if (reading.bass > 0 && !waveAnnounced) {
            waveAnnounced = true
            dlog(LOG, `Звук берём из анализатора PulseSync (${waveSource}, fftSize ${size}, ${wave.sampleRate} Гц).`)
        }

        return reading
    } catch (error) {
        // Аддон выключают или мост пропал — в следующий раз попробуем заново.
        wave = null
        waveStatus = 'ошибка'
        dwarnOnce(error)

        return NO_SOUND
    }
}

let waveErrorReported = false
function dwarnOnce(error: unknown): void {
    if (waveErrorReported) return
    waveErrorReported = true
    dwarn(LOG, 'Анализатор PulseSync перестал отвечать:', error)
}

// Один источник за раз: если мешать их через max, детектор видит ложные скачки при переключении.
function bassLevel(now: number): BassReading {
    const fromWave = waveBass(now)
    if (fromWave.bass > 0) return fromWave

    for (const probe of tapProbes.values()) {
        if (probe.context.state !== 'running') continue
        const reading = bassOf(probe)
        if (reading.bass > 0) return reading
    }

    return captureProbe && source ? bassOf(captureProbe) : NO_SOUND
}

function isPlaying(): boolean {
    const audio = element ?? currentAudio()

    return audio ? !audio.paused : true
}

// --- Куда идёт пульс: обложка и текущая строка страницы текста, фон из обложки ---
// Масштаб ставим самим элементам (style.scale), свечение — переменной --hs-glow на них же.
// Ничего не пишем на <html>: иначе браузер каждый кадр пересчитывает стили всей страницы.
let coverEl: HTMLElement | null = null
let lineEl: HTMLElement | null = null
let slots: HTMLElement[] = []
const writtenScale = new WeakMap<HTMLElement, number>()
const writtenGlow = new WeakMap<HTMLElement, number>()

function clearElement(target: HTMLElement | null): void {
    if (!target) return

    target.style.removeProperty('scale')
    target.style.removeProperty('--hs-glow')
    writtenScale.delete(target)
    writtenGlow.delete(target)
}

function writeScale(target: HTMLElement, value: number): void {
    if (Math.abs(value - (writtenScale.get(target) ?? 1)) < 0.0005) return

    writtenScale.set(target, value)
    if (value === 1) target.style.removeProperty('scale')
    else target.style.scale = value.toFixed(4)
}

function writeGlow(target: HTMLElement, value: number): void {
    if (Math.abs(value - (writtenGlow.get(target) ?? 0)) < 0.01 && !(value === 0 && writtenGlow.get(target))) return

    writtenGlow.set(target, value)
    if (value === 0) target.style.removeProperty('--hs-glow')
    else target.style.setProperty('--hs-glow', value.toFixed(3))
}

function coverNode(): HTMLElement | null {
    if (coverEl?.isConnected) return coverEl

    coverEl = document.querySelector<HTMLElement>(`#${VIEW_ID} .hs-lv-cover`)
    return coverEl
}

// Строка поменялась — со старой снимаем пульс, она спокойно уходит в прошлые.
function lineNode(): HTMLElement | null {
    if (lineEl?.isConnected && lineEl.classList.contains('hs-lv-active')) return lineEl

    clearElement(lineEl)
    lineEl = document.querySelector<HTMLElement>(`#${VIEW_ID} .hs-lv-line.hs-lv-active:not(.hs-lv-static)`)
    return lineEl
}

function backgroundNodes(): HTMLElement[] {
    if (slots.length && slots.every((slot) => slot.isConnected)) return slots

    slots = Array.from(document.querySelectorAll<HTMLElement>(`#${BACKGROUND_ID} .hokensync-cover-slot`))
    return slots
}

// Собственный фон страницы текста (размытая обложка, два слоя). Он плотный и лежит поверх общего фона из обложки,
// поэтому общий фон под страницей текста не виден и пульсировать должен именно этот.
let backdropLayers: HTMLElement[] = []

function backdropNodes(): HTMLElement[] {
    if (backdropLayers.length && backdropLayers.every((layer) => layer.isConnected)) return backdropLayers

    backdropLayers = Array.from(document.querySelectorAll<HTMLElement>(`#${VIEW_ID} .hs-lv-backdrop > i`))

    return backdropLayers
}

function backgroundVisible(): boolean {
    const layer = document.getElementById(BACKGROUND_ID)

    return Boolean(layer) && getComputedStyle(layer!).display !== 'none'
}

// Обложка родного полного экрана: самая большая квадратная картинка окна, вместе с обёрткой того же размера.
// Ищем не каждый кадр (перебор картинок дорогой), а раз в секунду; смена трека подхватывается сама.
let nativeEl: HTMLElement | null = null
let nativeCheckedAt = 0

function fullscreenOpen(): boolean {
    return document.querySelector(FULLSCREEN_MODAL) !== null
}

function nativeCoverNode(): HTMLElement | null {
    const now = performance.now()

    if (nativeEl?.isConnected && now - nativeCheckedAt < 1000) return nativeEl

    nativeCheckedAt = now

    const modal = document.querySelector<HTMLElement>(FULLSCREEN_MODAL)
    let found: HTMLElement | null = null

    if (modal) {
        let best: HTMLImageElement | null = null
        let bestArea = 0

        modal.querySelectorAll<HTMLImageElement>('img').forEach((image) => {
            const rect = image.getBoundingClientRect()
            const square = Math.abs(rect.width - rect.height) <= rect.width * 0.08

            if (rect.width < 96 || !square || rect.width > window.innerWidth * 0.9) return

            if (rect.width * rect.height > bestArea) {
                best = image
                bestArea = rect.width * rect.height
            }
        })

        const image = best as HTMLImageElement | null

        if (image) {
            const imageRect = image.getBoundingClientRect()

            found = image

            for (let parent = image.parentElement; parent && parent !== modal; parent = parent.parentElement) {
                const rect = parent.getBoundingClientRect()

                if (Math.abs(rect.width - imageRect.width) > 6 || Math.abs(rect.height - imageRect.height) > 6) break

                found = parent
            }
        }
    }

    if (found !== nativeEl) {
        clearElement(nativeEl)
        nativeEl = found
    }

    return nativeEl
}

function applyPulse(value: number): void {
    const strength = options.pulseStrength / 5
    // Форму (плавное нарастание и возврат) уже задаёт сам пульс в tick(), поэтому здесь значение идёт как есть.
    const shaped = value
    const glow = options.pulseGlow ? Math.min(1, shaped * (0.6 + 0.4 * strength)) : 0

    const cover = options.pulseCover ? coverNode() : null
    if (cover) {
        writeScale(cover, 1 + COVER_SCALE * strength * shaped)
        writeGlow(cover, glow)
    } else if (coverEl) {
        clearElement(coverEl)
        coverEl = null
    }

    // Родной полный экран без нашей страницы текста: пульсирует его обложка (без свечения: его цвета у нас нет).
    const native = options.pulseCover && !viewOpen() ? nativeCoverNode() : null
    if (native) {
        writeScale(native, 1 + COVER_SCALE * strength * shaped)
    } else if (nativeEl) {
        clearElement(nativeEl)
        nativeEl = null
    }

    const line = options.pulseLyrics ? lineNode() : null
    if (line) {
        writeScale(line, 1 + LINE_SCALE * strength * shaped)
        writeGlow(line, glow)
    } else if (lineEl) {
        clearElement(lineEl)
        lineEl = null
    }

    if (options.pulseBackground) {
        for (const slot of backgroundNodes()) writeScale(slot, 1 + BACKGROUND_SCALE * strength * shaped)
        for (const layer of backdropNodes()) writeScale(layer, 1 + BACKGROUND_SCALE * strength * shaped)
    } else {
        if (slots.length) {
            slots.forEach(clearElement)
            slots = []
        }

        if (backdropLayers.length) {
            backdropLayers.forEach(clearElement)
            backdropLayers = []
        }
    }
}

function resetVars(): void {
    clearElement(coverEl)
    clearElement(lineEl)
    clearElement(nativeEl)
    slots.forEach(clearElement)
    backdropLayers.forEach(clearElement)
    coverEl = null
    lineEl = null
    nativeEl = null
    slots = []
}

// Чувствительность 1…10 (5 — как раньше): чем больше, тем ниже пороги всех алгоритмов.
function tune(): void {
    if (options.pulseSensitivity === tunedSensitivity) return

    tunedSensitivity = options.pulseSensitivity
    const shift = 5 - tunedSensitivity

    detector = new BeatDetector({ thresholdK: 1.5 + shift * 0.1, beatRatio: 0.6 + shift * 0.04 })
    onset = new OnsetDetector(1.6 + shift * 0.12)
    energy.setGate(0.35 + shift * 0.04)
}

function describePlayer(): string[] {
    try {
        const player = (window.sonataState as unknown as { currentMediaPlayer?: { value?: unknown } } | undefined)?.currentMediaPlayer?.value

        return player && typeof player === 'object' ? propertyNames(player).slice(0, 40) : []
    } catch {
        return []
    }
}

function reportSilence(now: number): void {
    if (heardSignal || silenceReported || now - startedAt < SILENCE_REPORT_MS || !isPlaying()) return

    silenceReported = true
    dlog(LOG, 'Звук пока не приходит, ждём источник (обычно анализатор PulseSync подключается чуть позже).', {
        pulseSyncAnalyser: waveStatus,
        pulseSyncBridge: Boolean(window.__PULSESYNC_WAVE_ANALYSER__),
        audioFound: Boolean(element ?? currentAudio()),
        audioCount: allAudio().length,
        playHookSeen: seenMedia.size,
        sonataState: Boolean(window.sonataState),
        playerKeys: describePlayer(),
        captureConnected: Boolean(source),
        captureContext: context?.state ?? 'нет',
        yandexGraphTaps: tapProbes.size,
        yandexGraphStates: Array.from(tapProbes.keys()).map((item) => item.state),
    })
}

function tick(now: number): void {
    frame = requestAnimationFrame(tick)

    const elapsed = lastFrameTime ? Math.min(100, now - lastFrameTime) : 16.7
    lastFrameTime = now

    const reading = bassLevel(now)

    if (reading.bass > 0 && !heardSignal) {
        heardSignal = true
        dlog(LOG, 'Сигнал есть, пульсация работает (алгоритм: ' + options.pulseAlgorithm + ').')
    }
    reportSilence(now)

    const algorithm = options.pulseAlgorithm

    // Бас: удар бочки — размер сразу прыгает вверх, потом плавно возвращается (проверки в beat-detector.ts).
    if (algorithm === 'bass' || algorithm === 'mix') {
        const hit = detector.push(reading.bass, now, reading.share, reading.mid)

        bassTarget = hit > bassTarget ? hit : bassTarget * Math.exp(-elapsed / TARGET_RELEASE_MS)
        bassPulse += (bassTarget - bassPulse) * (1 - Math.exp(-elapsed / ATTACK_MS))
        if (bassTarget < 0.005 && bassPulse < 0.005) {
            bassTarget = 0
            bassPulse = 0
        }
    }

    // Энергия: плавно за громкостью всего звука.
    if (algorithm === 'energy' || algorithm === 'mix') energyPulse = energy.push(reading.full, elapsed)

    // Всплески: резкий рост всего, что выше баса.
    if (algorithm === 'flux') {
        const upper = Math.sqrt(Math.max(0, reading.full * reading.full - reading.bass * reading.bass))
        const hit = onset.push(upper, now)
        fluxPulse = hit > fluxPulse ? hit : fluxPulse * Math.exp(-elapsed / FLUX_RELEASE_MS)
        if (fluxPulse < 0.005) fluxPulse = 0
    }

    const value =
        algorithm === 'bass'
            ? bassPulse
            : algorithm === 'energy'
              ? energyPulse * 0.85
              : algorithm === 'flux'
                ? fluxPulse
                : Math.max(bassPulse, energyPulse * 0.5)

    applyPulse(Math.min(1, value))
}

function viewOpen(): boolean {
    return Boolean(document.getElementById(VIEW_ID))
}

// Пульс нужен, пока есть что пульсировать: открыта страница текста или виден фон из обложки.
function wanted(): boolean {
    if (viewOpen() && (options.pulseCover || options.pulseLyrics || options.pulseBackground)) return true
    if (options.pulseCover && fullscreenOpen()) return true

    return options.pulseBackground && backgroundVisible()
}

function enabled(): boolean {
    return options.beatShake && document.documentElement.getAttribute('data-hokensync-anim') !== 'off'
}

function start(): void {
    if (frame) return

    lastFrameTime = 0
    startedAt = performance.now()
    heardSignal = false
    silenceReported = false
    frame = requestAnimationFrame(tick)

    if (!announced) {
        announced = true
        dlog(LOG, 'Пульсация запущена.')
    }
}

function stop(): void {
    if (frame) cancelAnimationFrame(frame)

    frame = 0
    bassPulse = 0
    bassTarget = 0
    fluxPulse = 0
    energyPulse = 0
    detector.reset()
    onset.reset()
    energy.reset()
    resetVars()
    releaseCapture()
}

let lastAlgorithm = ''

function check(): void {
    options = getHokenSettings()
    tune()

    if (options.pulseAlgorithm !== lastAlgorithm) {
        lastAlgorithm = options.pulseAlgorithm
        bassPulse = 0
        bassTarget = 0
        fluxPulse = 0
        energyPulse = 0
    }

    if (!enabled()) {
        if (!offReported) {
            offReported = true
            dlog(LOG, 'Пульсация выключена: выключена «Тема HokenSync» или включено «Отключить анимации».')
        }
        if (frame || element) stop()

        // Пульсации нет — перехват звука Яндекс Музыки не нужен.
        uninstallHooks()

        return
    }
    offReported = false
    installHooks()

    if (!wanted()) {
        if (frame || element) stop()

        return
    }

    ensureCapture()
    resumeContext()
    start()
}

function installHooks(): void {
    try {
        installPlayHook()
        installTap()
    } catch (error) {
        dwarn(LOG, 'Не удалось подключиться к звуку Яндекс Музыки:', error)
    }
}

function uninstallHooks(): void {
    if (!originalConnect && !originalPlay) return

    uninstallTap()
    uninstallPlayHook()
    seenMedia.clear()
}

export function startBeatShake(): () => void {
    const timer = window.setInterval(check, CHECK_MS)
    const onGesture = (): void => resumeContext()

    document.addEventListener('pointerdown', onGesture, true)
    document.addEventListener('keydown', onGesture, true)
    check()

    return () => {
        window.clearInterval(timer)
        document.removeEventListener('pointerdown', onGesture, true)
        document.removeEventListener('keydown', onGesture, true)
        stop()
        uninstallTap()
        uninstallPlayHook()
        seenMedia.clear()
        void context?.close().catch(() => undefined)
        context = null
        captureProbe = null
        failed = new WeakSet()
        wave = null
        waveBins = null
        waveStatus = 'не проверен'
        waveCheckedAt = 0
    }
}
