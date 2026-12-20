import { getAudioContext, getMic } from './audio'

/**
 * Voice-activity detection and segment capture.
 *
 * This is the piece that makes the assistant reliable, and it exists because
 * the browser's SpeechRecognition does not. That API dies silently under
 * always-on use — Chrome throttles it, it stops firing events, and nothing you
 * can catch tells you it has gone deaf. Detecting that a human is speaking is
 * not a language problem, though; it is an energy problem, and energy on the
 * microphone signal is something we can measure ourselves, every frame, with no
 * black box that can quietly stop answering.
 *
 * So: a running-mean noise floor, a threshold above it, and a hysteresis gate.
 * When the signal crosses the threshold a fresh recorder starts; when it falls
 * quiet for long enough the recorder stops and hands back one self-contained
 * audio blob for the bridge to transcribe. The detection is instant and local
 * — that is what makes barge-in feel natural — and the words come back a moment
 * later from a real transcriber that cannot silently fail the way the browser
 * one did.
 *
 * Hearing himself is the one hard part. The microphone picks up JARVIS's own
 * voice through the speakers, and raw energy cannot tell that from the user.
 * Two things handle it: getUserMedia is asked for echo cancellation, which
 * removes most of the playback, and while he is speaking the trigger threshold
 * is raised so the residue that leaks through does not cross it. A text check
 * after transcription is the final backstop, in voice.ts.
 */

export type VadHandlers = {
  /** The signal crossed into speech. Instant; this is the barge-in trigger. */
  onStart: () => void
  /** Speech ended. The blob is one complete, decodable audio file. */
  onEnd: (audio: Blob, ms: number) => void
  /** 0..1 smoothed input level, for the caption/orb while capturing. */
  onLevel: (v: number) => void
  /** Capture is impossible — no microphone, or no MediaRecorder support. */
  onError: (message: string) => void
}

export type Vad = {
  stop: () => void
  /** End any active speech segment immediately so it can be transcribed. */
  flush: () => void
  /** Push-to-talk mode: start capturing immediately and suppress silence splitting. */
  setPushToTalk: (active: boolean) => void
  /** Raise the trigger bar while JARVIS speaks, so his own playback leaking
   *  past echo cancellation does not register as the user talking. */
  setGuard: (on: boolean) => void
  live: () => boolean
  /** Live internals, for the diagnostics panel. */
  meter: () => { energy: number; floor: number; threshold: number; speaking: boolean }
}

// ---------------------------------------------------------------------------
// Tuning
// ---------------------------------------------------------------------------

/** How far above the noise floor the signal must rise to count as speech.
 *  The floor tracks the room, so this is a ratio, not an absolute level. */
const TRIGGER_OVER_FLOOR = 2.1
/** While he is speaking, demand this much more, so residual echo is ignored. */
const GUARD_BOOST = 2.4
/** Falling back below trigger×this ends the segment. Hysteresis stops a single
 *  dip mid-word from cutting a sentence in half. */
const RELEASE_RATIO = 0.80

/** Sustained energy for this long confirms speech rather than a knock or click. */
const START_MS = 70
const SILENCE_MS = 850
const MIN_SPEECH_MS = 220
const MAX_MS = 10000

/** The floor adapts slowly upward (a fan spinning up) and quickly downward (a
 *  door closing), so it settles to genuine ambient noise without chasing speech. */
const FLOOR_UP = 0.0008
const FLOOR_DOWN = 0.02

function pickMime(): string {
  const candidates = [
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/ogg;codecs=opus',
    'audio/mp4',
  ]
  for (const m of candidates) {
    if (typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(m)) {
      return m
    }
  }
  return ''
}

export async function startVad(h: VadHandlers): Promise<Vad> {
  let stream: MediaStream
  try {
    stream = await getMic()
  } catch (err) {
    h.onError(
      err instanceof DOMException && err.name === 'NotAllowedError'
        ? 'Microphone access denied — voice input is unavailable.'
        : 'No microphone available.',
    )
    return { stop: () => {}, flush: () => {}, setPushToTalk: () => {}, setGuard: () => {}, live: () => false, meter: () => ({ energy: 0, floor: 0, threshold: 0, speaking: false }) }
  }

  if (typeof MediaRecorder === 'undefined') {
    h.onError('This browser cannot record audio — voice input is unavailable.')
    return { stop: () => {}, flush: () => {}, setPushToTalk: () => {}, setGuard: () => {}, live: () => false, meter: () => ({ energy: 0, floor: 0, threshold: 0, speaking: false }) }
  }

  const mime = pickMime()
  const ctx = getAudioContext()
  // Some browsers start an AudioContext suspended even after a gesture; resume
  // is a no-op when it is already running, and retry on first interaction.
  if (ctx.state === 'suspended') void ctx.resume()
  const resumeOnGesture = () => {
    if (ctx.state === 'suspended') void ctx.resume()
    if (ctx.state === 'running') {
      window.removeEventListener('pointerdown', resumeOnGesture, true)
      window.removeEventListener('keydown', resumeOnGesture, true)
    }
  }
  window.addEventListener('pointerdown', resumeOnGesture, true)
  window.addEventListener('keydown', resumeOnGesture, true)
  const source = ctx.createMediaStreamSource(stream)
  const analyser = ctx.createAnalyser()
  analyser.fftSize = 1024
  analyser.smoothingTimeConstant = 0.35
  source.connect(analyser)
  const buf = new Float32Array(analyser.fftSize)

  let stopped = false
  let guard = false
  let pushToTalk = false
  let floor = 0.006
  let smoothEnergy = 0
  let threshold = 0

  // Segment state.
  let recorder: MediaRecorder | null = null
  let parts: Blob[] = []
  let armedAt = 0 // energy first rose; recording may be pre-rolling
  let speaking = false
  let speechStartedAt = 0
  let lastLoud = 0
  let lastTickAt = performance.now()
  let ticker: ReturnType<typeof setInterval> | null = null

  const rms = (): number => {
    analyser.getFloatTimeDomainData(buf)
    let sum = 0
    for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i]
    return Math.sqrt(sum / buf.length)
  }

  const startRecorder = () => {
    parts = []
    try {
      recorder = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream)
      recorder.ondataavailable = (e) => {
        if (e.data && e.data.size) parts.push(e.data)
      }
      recorder.start()
    } catch {
      try {
        recorder = new MediaRecorder(stream)
        recorder.ondataavailable = (e) => {
          if (e.data && e.data.size) parts.push(e.data)
        }
        recorder.start()
      } catch (err) {
        recorder = null
        h.onError(`Audio recording failed: ${err instanceof Error ? err.message : String(err)}`)
      }
    }
  }

  const discardRecorder = () => {
    if (!recorder) return
    try {
      recorder.ondataavailable = null
      if (recorder.state !== 'inactive') recorder.stop()
    } catch {
      /* already gone */
    }
    recorder = null
    parts = []
  }

  const endSegment = () => {
    const rec = recorder
    const startedAt = speechStartedAt
    speaking = false
    speechStartedAt = 0
    if (!rec) return
    recorder = null

    const finalise = () => {
      const type = rec.mimeType || mime || 'audio/webm'
      const blob = new Blob(parts, { type })
      parts = []
      const ms = startedAt ? performance.now() - startedAt : 0
      if (!pushToTalk && ms < MIN_SPEECH_MS) return
      h.onEnd(blob, ms)
    }
    rec.onstop = finalise
    try {
      if (rec.state !== 'inactive') rec.stop()
      else finalise()
    } catch {
      finalise()
    }
  }

  const tick = () => {
    if (stopped) return
    if (ctx.state === 'suspended') void ctx.resume()

    const now = performance.now()
    if (now - lastTickAt > 2000 && (speaking || armedAt !== 0)) {
      // Tab was throttled or device slept; discard partial silence recording.
      armedAt = 0
      speaking = false
      speechStartedAt = 0
      discardRecorder()
    }
    lastTickAt = now

    const energy = rms()
    smoothEnergy += (energy - smoothEnergy) * 0.5
    h.onLevel(Math.min(1, smoothEnergy * 12))

    // Adapt the floor only when we are confident this is not speech.
    if (!speaking && armedAt === 0) {
      const rate = smoothEnergy > floor ? FLOOR_UP : FLOOR_DOWN
      floor += (smoothEnergy - floor) * rate
      floor = Math.max(floor, 0.0015)
    }

    threshold = floor * TRIGGER_OVER_FLOOR * (guard ? GUARD_BOOST : 1)
    const release = threshold * RELEASE_RATIO

    if (!speaking) {
      if (pushToTalk) return
      if (smoothEnergy > threshold) {
        if (armedAt === 0) {
          // Onset: start recording immediately so the first phoneme is captured,
          // before we have even confirmed this is speech. If it turns out to be
          // a blip, the recorder is discarded and nothing was lost.
          armedAt = now
          startRecorder()
        } else if (now - armedAt >= START_MS) {
          // Confirmed. This is the moment barge-in fires.
          speaking = true
          speechStartedAt = armedAt
          lastLoud = now
          h.onStart()
        }
      } else if (armedAt !== 0) {
        // Rose and fell without confirming — a knock, a click, a lip smack.
        armedAt = 0
        discardRecorder()
      }
    } else {
      if (smoothEnergy > release) lastLoud = now
      if (pushToTalk) return
      const quietFor = now - lastLoud
      const runFor = now - speechStartedAt
      if (quietFor >= SILENCE_MS || runFor >= MAX_MS) {
        armedAt = 0
        endSegment()
      }
    }
  }

  const isElectron =
    typeof navigator !== 'undefined' && /Electron/i.test(navigator.userAgent)
  const onVisChange = () => {
    if (
      !isElectron &&
      typeof document !== 'undefined' &&
      document.hidden &&
      (speaking || armedAt !== 0)
    ) {
      armedAt = 0
      speaking = false
      speechStartedAt = 0
      discardRecorder()
    }
  }
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onVisChange)
  }

  // 25Hz energy sampling uses far less CPU than 60fps rAF and continues
  // running smoothly when the Electron top-bar widget is hidden.
  ticker = setInterval(tick, 40)
  tick()

  return {
    stop: () => {
      stopped = true
      if (ticker) clearInterval(ticker)
      ticker = null
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisChange)
      }
      window.removeEventListener('pointerdown', resumeOnGesture, true)
      window.removeEventListener('keydown', resumeOnGesture, true)
      discardRecorder()
      try {
        source.disconnect()
      } catch {
        /* noop */
      }
    },
    flush: () => {
      if (speaking || armedAt !== 0) {
        armedAt = 0
        endSegment()
      }
    },
    setPushToTalk: (active) => {
      pushToTalk = active
      if (ctx.state === 'suspended') void ctx.resume()
      if (active && !speaking) {
        if (armedAt === 0) {
          armedAt = performance.now()
          startRecorder()
        }
        speaking = true
        speechStartedAt = armedAt
        lastLoud = performance.now()
      }
    },
    setGuard: (on) => {
      guard = on
    },
    live: () => !stopped,
    meter: () => ({ energy: smoothEnergy, floor, threshold, speaking }),
  }
}
