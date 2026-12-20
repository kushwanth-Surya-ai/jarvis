/**
 * A single shared microphone stream plus an analyser, so the reactor can pulse
 * with the user's voice. Opening the mic more than once causes Chrome to drop
 * the earlier stream, so everything that needs audio goes through here.
 */

let stream: MediaStream | null = null
let ctx: AudioContext | null = null
let analyser: AnalyserNode | null = null
let buf: Uint8Array | null = null

const VIRTUAL_MIC = /\b(blackhole|soundflower|loopback|vb-cable|virtual|existential)\b/i

export function selectHardwareMic(
  inputs: Array<{ deviceId: string; label: string }>,
): string | undefined {
  const hardware = inputs.find(
    (d) =>
      d.deviceId &&
      d.deviceId !== 'default' &&
      d.deviceId !== 'communications' &&
      !VIRTUAL_MIC.test(d.label),
  )
  return hardware?.deviceId
}

export async function getMic(): Promise<MediaStream> {
  if (stream && stream.getAudioTracks().some((t) => t.readyState === 'live')) {
    return stream
  }
  const constraints = {
    echoCancellation: true,
    noiseSuppression: true,
    autoGainControl: true,
  }
  stream = await navigator.mediaDevices.getUserMedia({ audio: constraints })

  const activeLabel = stream.getAudioTracks()[0]?.label ?? ''
  if (VIRTUAL_MIC.test(activeLabel) && navigator.mediaDevices.enumerateDevices) {
    const devices = await navigator.mediaDevices.enumerateDevices()
    const inputs = devices.filter((d) => d.kind === 'audioinput')
    const hardwareId = selectHardwareMic(inputs)
    if (hardwareId) {
      stream.getTracks().forEach((t) => t.stop())
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { ...constraints, deviceId: { exact: hardwareId } },
      })
    }
  }
  return stream
}

export function activeMicLabel(): string {
  return stream?.getAudioTracks()[0]?.label ?? ''
}

/**
 * Create and resume the shared AudioContext synchronously inside a user
 * gesture (click / keydown), before any `await` expires browser activation.
 */
export function unlockMicAudio(): AudioContext {
  if (!ctx || ctx.state === 'closed') {
    ctx = new AudioContext()
  }
  if (ctx.state === 'suspended') {
    void ctx.resume()
  }
  return ctx
}

export function getAudioContext(): AudioContext {
  return unlockMicAudio()
}

export async function startAnalyser(): Promise<void> {
  if (analyser) return
  const s = await getMic()
  const c = getAudioContext()
  const src = c.createMediaStreamSource(s)
  analyser = c.createAnalyser()
  analyser.fftSize = 512
  analyser.smoothingTimeConstant = 0.75
  src.connect(analyser)
  buf = new Uint8Array(analyser.frequencyBinCount)
}

/** 0..1 loudness. Returns 0 before the analyser is up. */
export function micLevel(): number {
  if (!analyser || !buf) return 0
  analyser.getByteFrequencyData(buf as Uint8Array<ArrayBuffer>)
  let sum = 0
  // Skip the lowest bins — they're mostly rumble and mains hum.
  for (let i = 4; i < buf.length; i++) sum += buf[i]
  const avg = sum / (buf.length - 4) / 255
  // Voice sits low in this range; stretch it so the visuals actually move.
  return Math.min(1, avg * 3.2)
}

/** Analyser fed from an <audio> element, so the orb reacts while JARVIS talks. */
export function attachOutputAnalyser(el: HTMLAudioElement): () => number {
  const c = new AudioContext()
  const src = c.createMediaElementSource(el)
  const a = c.createAnalyser()
  a.fftSize = 512
  a.smoothingTimeConstant = 0.7
  src.connect(a)
  a.connect(c.destination)
  const b = new Uint8Array(a.frequencyBinCount)
  return () => {
    a.getByteFrequencyData(b as Uint8Array<ArrayBuffer>)
    let sum = 0
    for (let i = 2; i < b.length; i++) sum += b[i]
    return Math.min(1, sum / (b.length - 2) / 255 * 3)
  }
}
