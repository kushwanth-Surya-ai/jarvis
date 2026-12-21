import { BRIDGE_HTTP_URL } from '../config'
import { activeMicLabel, getMic } from './audio'
import { speakingNow, speakingSince } from './tts'
import { startVad, type Vad } from './vad'
import { caps } from './capabilities'
import { useStore } from '../store'

/**
 * The voice loop.
 *
 * One recogniser, running for the life of the page. It is never torn down for
 * a turn, and that single fact is most of what separates this from a kiosk:
 * the microphone is still open while JARVIS is talking, so you can cut him off
 * the way you would cut off a person.
 *
 * The obvious design — one recogniser hunting for the wake word, a second one
 * capturing the command, stopping the first to start the second because the
 * browser only hands out one at a time — is what this replaces. It works, but
 * nothing is listening during an answer, so barge-in is impossible, and every
 * restart leaves a quarter-second of deafness that eats whole wake words.
 *
 * Keeping the mic open costs one thing: JARVIS hears himself through the
 * speakers. That is handled here in text rather than in acoustics — see
 * `isEcho` — because the browser gives SpeechRecognition its own capture and
 * won't let us put a canceller in front of it.
 */

export type VoiceMode =
  /** Powered down. Only his name matters. */
  | 'wake'
  /** He is expecting you to speak. Everything is a command. */
  | 'command'
  /** He is thinking or talking. Anything you say is an interruption. */
  | 'guard'
  /** Something is playing that must not be transcribed at all. */
  | 'deaf'

export type VoiceHandlers = {
  /** Read fresh on every result, so the app never has to re-subscribe. */
  mode: () => VoiceMode
  /** Fired on his name, from a partial — waiting for endpointing feels slow.
   *  `trailing` is whatever followed it, so "Jarvis, what's the weather" is
   *  one breath rather than two turns. */
  onWake: (trailing: string) => void
  /** The user has genuinely started talking. This is the barge-in trigger. */
  onSpeechStart: () => void
  /** Live transcript, for the caption under the reactor. */
  onPartial: (text: string) => void
  /** Called while bridge STT is actively transcribing a flushed segment. */
  onTranscribing?: (busy: boolean) => void
  /** Optional hook when VAD finishes a spoken segment; return true to skip /stt. */
  onEndCapture?: () => boolean | void
  /**
   * A non-wake phrase heard while dormant. Return true if it was a standalone
   * command (e.g. "close now") so it is not logged as dropped.
   */
  onIdleCommand?: (text: string) => boolean
  /** A complete, endpointed utterance. */
  onUtterance: (text: string) => void
  /** The recogniser is unusable. Distinct from the user saying nothing. */
  onError: (message: string) => void
}

export type Voice = {
  stop: () => void
  /** Commit any in-progress or buffered speech immediately. */
  flush?: () => void
  /** Push-to-talk mode: capture continuously while held and show live preview. */
  setPushToTalk?: (active: boolean) => void
  /** True while a recogniser is actually running. */
  live: () => boolean
}

// ---------------------------------------------------------------------------
// Endpointing
// ---------------------------------------------------------------------------

/** One utterance often produces several partials containing his name. */
const WAKE_DEBOUNCE = 1500

/**
 * His name, and the only wake phrase.
 *
 * The optional prefix is genuinely optional: addressing him by name alone is
 * correct, and during an answer "Jarvis" on its own is the natural way to cut
 * in. The negative lookahead keeps possessives ("Jarvis's job") from waking him.
 *
 * The alternates are not padding. "Jarvis" is not in a general dictation
 * model's high-frequency vocabulary, and Chrome routinely returns Travis,
 * Jervis, Jarvys or Java's for a perfectly clear utterance — every one of which
 * used to be silently discarded, so the wake word "just didn't work" with no
 * indication why. Better a rare false wake than a name that does not answer.
 */
export const WAKE =
  /\b(?:hey|hi|ok|okay|yo)?\s*(?:jarvis|jarvys|jervis|travis|jarviss|java's|jarv)\b(?!'s)/i

/** Everything after the wake phrase, which is usually the actual command. */
export function afterWake(text: string): string {
  const m = WAKE.exec(text)
  if (!m) return ''
  return text
    .slice(m.index + m[0].length)
    .replace(/^[\s,.:;!?-]+/, '')
    .trim()
}

// ---------------------------------------------------------------------------
// Assembling one utterance out of several segments
// ---------------------------------------------------------------------------

/**
 * Why this exists.
 *
 * The voice-activity detector is an energy gate, and energy is a fact about the
 * room rather than about the sentence. It ends a segment after a fixed quiet
 * gap, so "what's the weather in — " *pause* " — London" is two segments, two
 * transcripts and, before this, two turns: the first one asking the model a
 * truncated question, the second arriving as a bare noun with no question left
 * to attach it to. People pause. They pause to think of the word, to look at
 * something, mid-list, before the important part. An assistant that treats the
 * first gap as the end of the thought is one you have to talk to carefully, and
 * having to talk carefully is the whole failure.
 *
 * So the segment is no longer the turn. Transcripts accumulate here, and the
 * turn fires only when the text looks finished AND the room has gone quiet.
 *
 * Crucially this costs nothing in the common case. A complete sentence with no
 * one speaking fires immediately — `holdFor` returns 0 — so the latency of an
 * ordinary question is exactly what it was. The waiting only happens when there
 * is a reason to wait.
 */

/**
 * Ending on one of these means the sentence is not over, whatever the silence
 * says. Function words only: they are closed-class, so the list is complete in
 * a way a content-word list could never be, and none of them is a plausible
 * last word of a real request.
 */
const CONTINUES =
  /\b(and|or|but|so|because|since|if|when|while|that|which|who|whose|to|of|in|on|at|by|for|with|from|about|into|onto|over|under|between|through|the|a|an|my|your|his|her|its|our|their|is|are|was|were|be|been|do|does|did|have|has|had|can|could|would|should|will|shall|might|must|like|than|then|as|very|really|just|some|any|all|both|either|neither)$/i

/** Trailing punctuation a transcriber emits mid-thought. */
const TRAILS = /[,;:–—-]$/

/**
 * A barge-in this soon after he starts a sentence is him, not you.
 *
 * Echo cancellation and the raised guard threshold stop most of his playback
 * reaching the detector, but the attack of the very first syllable is the
 * loudest, least-cancelled thing in the whole answer — it arrives before the
 * canceller has adapted to it. Without this, a long answer could interrupt
 * itself on its own first word, which reads as JARVIS refusing to speak.
 *
 * Kept short deliberately. This is the one window where a genuine interruption
 * is also least likely: the user has not yet heard enough to want to stop him.
 */
const SELF_GUARD_MS = 350

/**
 * A quiet gap this long with a finished-looking sentence ends the turn.
 *
 * Small on purpose: by the time a transcript reaches the assembler the detector
 * has already sat through SILENCE_MS of quiet and the transcriber has taken its
 * own few hundred milliseconds, so roughly a second of real silence has passed
 * already. All this window has to catch is someone drawing breath to add one
 * more clause. Making it generous here is what would make every ordinary
 * question feel slow.
 */
const SETTLE_MS = 150
/** ...and this long when the sentence is plainly unfinished. */
const CONTINUE_MS = 1100
/**
 * Nothing is held longer than this in total. A ceiling rather than a timer:
 * without it, someone who ends every clause on "and" could hold a turn open
 * for ever, and the assistant would look like it had stopped listening.
 */
const MAX_HOLD_MS = 6000

/**
 * How long to keep waiting, given what has been said so far.
 * 0 means "this is a complete thought, send it now".
 */
function holdFor(text: string): number {
  const words = text.trim().split(/\s+/).filter(Boolean)
  if (!words.length) return CONTINUE_MS
  // An explicit terminator is the speaker telling us they are done.
  if (/[.!?]$/.test(text)) return 0
  if (TRAILS.test(text.trim())) return CONTINUE_MS
  if (CONTINUES.test(words[words.length - 1])) return CONTINUE_MS
  // One or two words is usually the start of something, not the whole of it —
  // except for the short commands that genuinely are complete.
  if (words.length <= 2 && !OVERRIDE.test(text)) return CONTINUE_MS
  return SETTLE_MS
}

type Assembler = {
  /** Add a transcript. `active` is true if the user is audibly still going. */
  feed: (text: string, active: boolean) => void
  /** Send whatever is held right now, if anything. */
  flush: () => void
  /** Throw away whatever is held — used when he stands down. */
  cancel: () => void
  held: () => string
}

const FILLERS = /\b(um+|uh+|er+|ah+|you know)\b/gi
const SELF_CORRECTION = /^.*?\b(?:no wait|wait no|actually|i mean|scratch that|sorry)\b[,.\s]*/i
const QUESTION_LEAD =
  /^(what|where|when|who|whom|whose|which|why|how|is|are|was|were|can|could|would|will|shall|do|does|did|have|has|had)\b/i

const PHONETIC_FIXES: Array<[RegExp, string]> = [
  [/\banti[- ]?gravity\b/gi, 'Antigravity'],
  [/\be[- ]?commerce\b/gi, 'e-commerce'],
  [/\bget hub\b/gi, 'GitHub'],
  [/\bv\.?\s*s\.?\s*code\b/gi, 'VS Code'],
  [/\bjava\s+script\b/gi, 'JavaScript'],
  [/\btype\s+script\b/gi, 'TypeScript'],
  [/\bpie\s+thon\b/gi, 'Python'],
]

/**
 * Clean up raw STT transcripts (Wispr Flow style): apply self-corrections,
 * fix common tech phonetic artifacts, strip vocal disfluencies, collapse
 * immediate word stutters, fix casing, and ensure end punctuation.
 */
export function formatUtterance(raw: string): string {
  let s = raw.trim()
  if (SELF_CORRECTION.test(s)) {
    const corrected = s.replace(SELF_CORRECTION, '').trim()
    if (corrected.split(/\s+/).length >= 2) s = corrected
  }
  for (const [pattern, replacement] of PHONETIC_FIXES) {
    s = s.replace(pattern, replacement)
  }
  // Collapse spelled-out names like "J A I" or "J. A. I." into "JAI"
  s = s.replace(/\b([A-Za-z])(?:[\s.-]+([A-Za-z])){2,7}\b/g, (m) =>
    m.replace(/[\s.-]+/g, '').toUpperCase(),
  )
  s = s
    .replace(FILLERS, ' ')
    .replace(/\b(\w+)\s+\1\b/gi, '$1')
    .replace(/\s+/g, ' ')
    .replace(/^[\s,.;:-]+/, '')
    .trim()
  if (!s) return ''
  s = s.replace(/\bi\b/g, 'I')
  s = s.charAt(0).toUpperCase() + s.slice(1)
  if (!/[.!?]$/.test(s)) {
    s += QUESTION_LEAD.test(s) ? '?' : '.'
  }
  return s
}

export function makeAssembler(h: {
  emit: (text: string) => void
  partial: (text: string) => void
}): Assembler {
  let held = ''
  let timer: ReturnType<typeof setTimeout> | null = null
  let firstAt = 0

  const clear = () => {
    if (timer) clearTimeout(timer)
    timer = null
  }

  const fire = () => {
    clear()
    const text = formatUtterance(held)
    held = ''
    firstAt = 0
    if (text) h.emit(text)
  }

  return {
    feed(text, active) {
      if (!text.trim()) return
      if (held && isDuplicateTail(held, text)) return
      held = `${held} ${text}`.replace(/\s+/g, ' ').trim()
      if (!firstAt) firstAt = Date.now()
      // The caption shows the whole thought as it assembles, not just the
      // fragment that happened to arrive last.
      h.partial(held)
      diag.holding = held
      clear()

      // Already talking again. Decide nothing now — the next transcript is
      // part of this same sentence and will bring more of it.
      if (active) {
        timer = setTimeout(fire, MAX_HOLD_MS)
        return
      }

      const wait = Math.min(
        holdFor(held),
        Math.max(0, MAX_HOLD_MS - (Date.now() - firstAt)),
      )
      diag.waitedMs = wait
      if (wait === 0) {
        fire()
        return
      }
      timer = setTimeout(fire, wait)
    },
    flush: fire,
    cancel() {
      clear()
      held = ''
      firstAt = 0
      diag.holding = ''
    },
    held: () => held,
  }
}

// ---------------------------------------------------------------------------
// Hearing himself
// ---------------------------------------------------------------------------

const norm = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9' ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()

function isDuplicateTail(existing: string, incoming: string): boolean {
  const a = norm(existing)
  const b = norm(incoming)
  if (!a || !b) return false
  return a === b || a.endsWith(` ${b}`)
}

function stripConsumedPrefix(chunk: string, consumed: string): string {
  const nc = norm(chunk)
  const np = norm(consumed)
  if (!nc || !np) return chunk
  if (nc === np) return ''
  if (chunk.toLowerCase().startsWith(consumed.toLowerCase())) {
    return chunk.slice(consumed.length).replace(/^[\s,.;:!?-]+/, '').trim()
  }
  if (nc.startsWith(`${np} `)) {
    const dropWords = np.split(' ').length
    const words = chunk.trim().split(/\s+/)
    return words.slice(dropWords).join(' ').replace(/^[\s,.;:!?-]+/, '').trim()
  }
  return chunk
}

/**
 * Short words that must always cut through, even when they collide with what
 * he happens to be saying. Suppressing "stop" because he just said "stop"
 * would be the single most infuriating failure this file could have.
 */
const OVERRIDE =
  /\b(stop|wait|jarvis|cancel|enough|quiet|hold on|shut up|never ?mind|forget it|no)\b/i

/**
 * Words too common to be evidence of anything.
 *
 * This set is the difference between a usable filter and an infuriating one.
 * "What about the second one?" is a perfectly ordinary follow-up, and every
 * word in it is likely to appear somewhere in the answer it follows — so a
 * naive bag-of-words match suppresses the user's real question as an echo.
 * Only distinctive words count as proof he is hearing himself.
 */
const STOP = new Set(
  ('a an the and or but so of to in on at by for with from is are was were be ' +
    'it its this that these those i you he she we they me him her them my your ' +
    'our their what which who how why when where do does did can could would ' +
    'should will shall not no yes if then than as about into over under out up ' +
    'down one two three first second third now here there just very really got ' +
    'get have has had say said tell me okay ok well right').split(' '),
)

/**
 * Is this the microphone hearing the speakers?
 *
 * Compared as bags of words rather than by string distance: the recogniser
 * mangles its own playback badly enough that a substring match rarely holds,
 * but the *words* survive.
 */
export function isEcho(heard: string, spoken: string): boolean {
  if (!spoken) return false
  if (OVERRIDE.test(heard)) return false

  const all = norm(heard).split(' ').filter(Boolean)
  if (!all.length) return true

  const mine = new Set(norm(spoken).split(' '))
  const content = all.filter((w) => !STOP.has(w))

  // Nothing distinctive was said at all, so there is no strong evidence either
  // way. Demand a total match before discarding it — the cost of dropping a
  // real question is much higher than the cost of one stray echo getting in.
  if (content.length < 2) {
    if (all.length < 2) return false
    return all.every((w) => mine.has(w))
  }

  let hits = 0
  for (const w of content) if (mine.has(w)) hits++
  return hits / content.length >= 0.6
}

// ---------------------------------------------------------------------------
// Diagnostics
// ---------------------------------------------------------------------------

/**
 * Live state of the voice loop, published on `window.__voice`.
 *
 * When someone says the wake word and nothing happens there are only a handful
 * of possible causes — the recogniser never started, it started and died, it is
 * running but hearing silence, or it is hearing you and transcribing the name
 * as something else. From outside the page those are indistinguishable, which
 * makes the failure impossible to report and impossible to fix. This tells them
 * apart in one glance.
 */
export const diag = {
  /** Which input engine is running: 'elevenlabs' (VAD+Scribe) or 'browser'. */
  engine: 'browser',
  /** Active microphone label reported by MediaStreamTrack. */
  mic: '',
  /** Whether the microphone pipeline is live. */
  running: false,
  /** Speech segments captured since load. */
  sessions: 0,
  /** The most recent transcript, whatever the mode. */
  heard: '',
  heardAt: 0,
  /** Last failure — a transcription error, or a capture error. */
  lastError: '',
  /** Times the wake word matched. */
  wakes: 0,
  /** Current mode, as the app last reported it. */
  mode: '',
  /** Why the last transcript was ignored — '' when it was accepted. */
  dropped: '',
  /** Transcripts accepted and passed to the app. */
  accepted: 0,
  /** Text assembled but not yet sent, because the thought looks unfinished. */
  holding: '',
  /** How long the assembler decided to wait before sending, in ms. */
  waitedMs: 0,
  /** Barge-ins suppressed because he had only just started the sentence. */
  selfGuarded: 0,
  /** Transcription failures (network, or the bridge speech proxy). */
  restarts: 0,
  /** Milliseconds the last transcription round-trip took. */
  idleMs: 0,
}

/** Record why a transcript went nowhere. Silence always has a reason; this is
 *  the difference between debugging it and speculating about it. */
function drop(why: string) {
  diag.dropped = why
}

if (typeof window !== 'undefined') {
  ;(window as unknown as Record<string, unknown>).__voice = diag
}

/**
 * Pick the voice engine and start it.
 *
 * Two engines, chosen by what the bridge reported at boot (see capabilities.ts):
 *   - ElevenLabs available -> local voice-activity detection for instant
 *     barge-in, and ElevenLabs Scribe for the words. The reliable path.
 *   - nothing configured -> the browser's own SpeechRecognition, so a student
 *     with no keys still has a working assistant. Less robust, but free and
 *     zero-setup, and guarded by a heartbeat so its silent death is recovered.
 *
 * The microphone is opened once here so a denied permission is reported loudly
 * rather than surfacing later as an unexplained deafness, whichever engine runs.
 */
export async function startVoice(h: VoiceHandlers): Promise<Voice> {
  try {
    await getMic()
  } catch (err) {
    diag.lastError = 'mic'
    h.onError(
      err instanceof DOMException && err.name === 'NotAllowedError'
        ? 'Microphone access denied — voice input is unavailable.'
        : 'No microphone available.',
    )
    return { stop: () => {}, live: () => false }
  }
  const useBridgeStt = caps().stt
  diag.engine = useBridgeStt ? 'elevenlabs' : 'browser'
  return useBridgeStt ? startBridgeVoice(h) : startBrowserVoice(h)
}

export type BridgeVoiceDeps = {
  startVadImpl?: typeof startVad
  fetchImpl?: typeof fetch
  bridgeUrl?: string
  speakingNowImpl?: typeof speakingNow
  speakingSinceImpl?: typeof speakingSince
  sttLangImpl?: () => string
}

/** VAD + bridge STT (local faster-whisper or ElevenLabs Scribe). */
export async function startBridgeVoice(
  h: VoiceHandlers,
  deps: BridgeVoiceDeps = {},
): Promise<Voice> {
  diag.engine = 'elevenlabs'
  diag.mic = activeMicLabel()
  const startVadFn = deps.startVadImpl ?? startVad
  const fetchFn = deps.fetchImpl ?? fetch
  const bridgeUrl = deps.bridgeUrl ?? BRIDGE_HTTP_URL
  const getSpeakingNow = deps.speakingNowImpl ?? speakingNow
  const getSpeakingSince = deps.speakingSinceImpl ?? speakingSince
  const getSttLang = deps.sttLangImpl ?? (() => useStore.getState().sttLang)
  let lastWake = 0
  let vad: Vad | null = null

  /**
   * Segments waiting for the transcriber, oldest first.
   *
   * This was a boolean — `if (transcribing) return` — and that single line was
   * the worst bug in the pause story. Segments arrive faster than Scribe
   * answers whenever someone speaks in bursts, which is exactly what pausing
   * mid-sentence looks like, so the second half of the thought was not merely
   * mis-timed, it was silently discarded. Queue instead: nothing a person says
   * out loud gets thrown away because the network was busy.
   *
   * Order is preserved because the drain is single-flight, which matters —
   * "London" arriving before "what's the weather in" is worse than either.
   */
  const pendingAudio: Blob[] = []
  let draining = false
  let flushAfterDrain = false
  let pttActive = false
  let previewRec: any = null
  let previewText = ''

  const stopPreview = () => {
    previewText = ''
    if (previewRec) {
      try {
        previewRec.abort()
      } catch {
        /* noop */
      }
      previewRec = null
    }
  }

  const startPreview = () => {
    stopPreview()
    const Ctor =
      typeof window !== 'undefined' &&
      ((window as any).SpeechRecognition ?? (window as any).webkitSpeechRecognition)
    if (!Ctor) return
    try {
      const r = new Ctor()
      r.continuous = true
      r.interimResults = true
      r.lang = useStore.getState().sttLang
      r.onresult = (e: any) => {
        if (!pttActive) return
        let line = ''
        for (let i = 0; i < e.results.length; i++) {
          const chunk = (e.results[i][0].transcript as string).trim()
          if (chunk) line = line ? `${line} ${chunk}` : chunk
        }
        if (line && line !== previewText) {
          previewText = line
          h.onPartial(line)
        }
      }
      r.onerror = () => {
        /* preview is best-effort only */
      }
      r.start()
      previewRec = r
    } catch {
      /* ignore preview errors */
    }
  }

  /**
   * Transcripts become turns here rather than one-per-segment.
   * See makeAssembler for why.
   */
  const assemble = makeAssembler({
    emit: (text) => {
      diag.dropped = ''
      diag.accepted++
      diag.holding = ''
      h.onUtterance(text)
    },
    partial: (text) => h.onPartial(text),
  })

  /**
   * Send one captured segment to the bridge and act on the words.
   *
   * The mode is re-read here, not at capture time, because a barge-in flips the
   * machine from 'guard' to 'listening' between the segment starting and its
   * transcript arriving — and the transcript belongs to the mode the user is in
   * now, not the one they interrupted.
   */
  const transcribe = async (blob: Blob) => {
    const mode = h.mode()
    if (mode === 'deaf') return
    if (blob.size < 300) {
      drop('segment too short')
      return
    }
    if (blob.size > 500_000) {
      drop('recording too large (tab throttled)')
      return
    }
    h.onTranscribing?.(true)
    const t0 = performance.now()
    try {
      const res = await fetchFn(`${bridgeUrl}/stt`, {
        method: 'POST',
        headers: {
          'content-type': blob.type || 'audio/webm',
          'x-stt-lang': getSttLang() === 'te-IN' ? 'te' : 'en',
        },
        body: blob,
      })
      diag.idleMs = Math.round(performance.now() - t0)
      if (!res.ok) {
        diag.restarts++
        diag.lastError = `stt ${res.status}`
        if (res.status === 507) {
          h.onError("Your Mac's disk is full — Jarvis can't hear you until space is freed.")
        }
        drop(`transcription failed (${res.status})`)
        return
      }
      const { text } = (await res.json()) as { text?: string }
      const said = (text ?? '').trim()
      diag.lastError = ''

      if (!said) {
        drop('nothing intelligible in the segment')
        return
      }

      // His own voice, come back through the microphone. The raised guard
      // threshold stops most of it at the door; this catches the rest.
      if (isEcho(said, getSpeakingNow())) {
        drop('echo of his own voice')
        return
      }

      diag.heard = said
      diag.heardAt = Date.now()
      if (mode !== 'wake' && !WAKE.test(said)) h.onPartial(said)

      if (mode === 'wake' && !flushAfterDrain) {
        if (WAKE.test(said) && Date.now() - lastWake > WAKE_DEBOUNCE) {
          lastWake = Date.now()
          diag.wakes++
          diag.dropped = ''
          diag.accepted++
          h.onWake(afterWake(said))
        } else if (h.onIdleCommand?.(said)) {
          diag.accepted++
        } else {
          drop(`heard "${said.slice(-40)}" — not his name`)
        }
        return
      }

      // Not a turn yet — a piece of one. The assembler decides when the thought
      // is finished, reading the words and whether the room is still noisy.
      assemble.feed(said, pttActive || (vad?.meter().speaking ?? false))
    } catch (err) {
      diag.restarts++
      diag.lastError = String(err)
      drop('could not reach the speech service')
    }
  }

  /** One transcription at a time, in the order the segments were spoken. */
  const drain = async () => {
    if (draining) return
    draining = true
    try {
      while (pendingAudio.length) {
        await transcribe(pendingAudio.shift()!)
      }
      if (flushAfterDrain) {
        flushAfterDrain = false
        assemble.flush()
      }
    } finally {
      draining = false
      h.onTranscribing?.(false)
    }
  }

  vad = await startVadFn({
    onStart: () => {
      const mode = h.mode()
      diag.mode = mode
      diag.sessions++
      if (mode === 'deaf') return
      // Standing down mid-thought throws the thought away with it. Otherwise
      // held text would surface as the opening of the *next* conversation.
      if (mode === 'wake') assemble.cancel()
      // In command mode (e.g., while he is saying "At your service, sir"),
      // user speech should clear the idle timer and enter active listening.
      if (mode === 'command') {
        h.onSpeechStart()
        return
      }
      // The barge-in. In guard mode the user has started talking over him, and
      // because the guard threshold is high this is a real interruption rather
      // than leaked playback — so cut him off now, do not wait for the words.
      if (mode === 'guard') {
        const since = getSpeakingSince()
        if (since && Date.now() - since < SELF_GUARD_MS) {
          diag.selfGuarded++
          return
        }
        h.onSpeechStart()
      }
    },
    onEnd: (blob) => {
      if (h.onEndCapture?.()) return
      pendingAudio.push(blob)
      void drain()
    },
    onLevel: () => {
      // Live audio level is shown by the mini glass card's red waveform bars;
      // avoid overwriting captions with a placeholder ellipsis.
    },
    onError: (message) => {
      diag.lastError = 'capture'
      diag.running = false
      h.onError(message)
    },
  })
  diag.running = vad.live()

  // Raise the trigger bar exactly while he speaks. The mode is polled rather
  // than pushed because nothing in the app pushes phase changes here, and a
  // 200ms lag on the echo gate is imperceptible.
  const guardPoll = setInterval(() => {
    const mode = h.mode()
    vad?.setGuard(mode === 'guard')
    // He has stood down — by Escape, by the idle timeout, or by dropping back
    // to the wake word. Anything half-said belonged to a conversation that is
    // over, and letting the hold expire later would open the next one with a
    // fragment of the last.
    if ((mode === 'wake' || mode === 'deaf') && assemble.held()) assemble.cancel()
  }, 200)

  return {
    stop: () => {
      clearInterval(guardPoll)
      stopPreview()
      assemble.cancel()
      vad?.stop()
      diag.running = false
    },
    setPushToTalk: (active) => {
      pttActive = active
      vad?.setPushToTalk(active)
      if (active) startPreview()
      else stopPreview()
    },
    flush: () => {
      flushAfterDrain = true
      vad?.flush()
      if (!draining && !pendingAudio.length) {
        flushAfterDrain = false
        assemble.flush()
        h.onTranscribing?.(false)
      }
    },
    live: () => vad?.live() ?? false,
  }
}

/* -------------------------------------------------------------------------- */
/* Browser fallback: SpeechRecognition                                        */
/* -------------------------------------------------------------------------- */

/**
 * The keyless path. Uses the browser's own SpeechRecognition for both detection
 * and transcription, so a student who has configured nothing still gets voice.
 *
 * It is the flakier engine — Chrome throttles it and it can go silent with no
 * event to catch — so a heartbeat watches it and forces a fresh session
 * whenever it stops showing signs of life. That single guard is the difference
 * between "the wake word stopped working halfway through the lesson" and an
 * assistant that keeps listening.
 */
function startBrowserVoice(h: VoiceHandlers): Voice {
  const Ctor =
    (window as any).SpeechRecognition ?? (window as any).webkitSpeechRecognition
  if (!Ctor) {
    h.onError('This browser has no speech recognition — use Chrome or Edge, or add an ElevenLabs key.')
    return { stop: () => {}, live: () => false }
  }

  let stopped = false
  let running = false
  let rec: any = null
  let settled = ''
  let interim = ''
  let started = false
  let barged = false
  let lastWake = 0
  let lastAlive = Date.now()
  let activeLang = useStore.getState().sttLang
  let silenceTimer: ReturnType<typeof setTimeout> | null = null
  let pttActive = false
  let finalizedUpTo = 0
  const consumedByIdx = new Map<number, string>()
  const latestInterimByIdx = new Map<number, string>()

  /** Same assembly rules as the premium path — a pause is not a full stop. */
  const assemble = makeAssembler({
    emit: (text) => {
      diag.dropped = ''
      diag.accepted++
      diag.holding = ''
      h.onUtterance(text)
    },
    partial: (text) => h.onPartial(text),
  })

  const touch = () => {
    lastAlive = Date.now()
  }

  const clearSilence = () => {
    if (silenceTimer) clearTimeout(silenceTimer)
    silenceTimer = null
  }

  const markInterimConsumed = () => {
    for (const [idx, rawText] of latestInterimByIdx) {
      if (idx >= finalizedUpTo && rawText) {
        consumedByIdx.set(idx, rawText)
      }
    }
    latestInterimByIdx.clear()
  }

  const reset = () => {
    clearSilence()
    settled = ''
    interim = ''
    started = false
    barged = false
  }

  const emit = () => {
    markInterimConsumed()
    const text = `${settled} ${interim}`.replace(/\s+/g, ' ').trim()
    const mode = h.mode()
    reset()
    if (!text || mode === 'deaf') return
    if (isEcho(text, speakingNow())) {
      drop('echo of his own voice')
      return
    }
    diag.heard = text
    diag.heardAt = Date.now()
    if (mode === 'wake') {
      assemble.cancel()
      if (WAKE.test(text) && Date.now() - lastWake > WAKE_DEBOUNCE) {
        lastWake = Date.now()
        diag.wakes++
        diag.dropped = ''
        diag.accepted++
        h.onWake(afterWake(text))
      } else if (h.onIdleCommand?.(text)) {
        diag.accepted++
      } else {
        drop(`heard "${text.slice(-40)}" — not his name`)
      }
      return
    }
    // The recogniser has already endpointed on its own 900ms gap; the assembler
    // decides whether that gap actually ended the thought. `false` because a
    // result only reaches here once the recogniser has gone quiet.
    assemble.feed(text, false)
  }

  const bumpSilence = (fast = false) => {
    clearSilence()
    // Commit fast once a final chunk arrives with no interim tail.
    silenceTimer = setTimeout(emit, fast ? 350 : 650)
  }

  const onResult = (e: any) => {
    touch()
    const mode = h.mode()
    diag.mode = mode
    if (mode === 'deaf') {
      interim = ''
      return
    }
    let fresh = ''
    interim = ''
    latestInterimByIdx.clear()
    const startIdx = Math.max(e.resultIndex ?? 0, finalizedUpTo)
    for (let i = startIdx; i < e.results.length; i++) {
      const rawChunk = (e.results[i][0].transcript as string).trim()
      const isFinal = Boolean(e.results[i].isFinal)
      const prevConsumed = consumedByIdx.get(i)
      const chunk = prevConsumed
        ? stripConsumedPrefix(rawChunk, prevConsumed)
        : rawChunk
      if (isFinal) {
        consumedByIdx.delete(i)
        finalizedUpTo = Math.max(finalizedUpTo, i + 1)
      } else if (rawChunk) {
        latestInterimByIdx.set(i, rawChunk)
      }
      if (!chunk) continue
      if (isFinal) fresh = fresh ? `${fresh} ${chunk}` : chunk
      else interim = interim ? `${interim} ${chunk}` : chunk
    }
    const heard = `${settled} ${fresh} ${interim}`.replace(/\s+/g, ' ').trim()
    if (!heard) return
    if (isEcho(`${fresh} ${interim}`, speakingNow())) {
      interim = ''
      return
    }

    if (mode === 'wake') {
      settled = `${settled} ${fresh}`.replace(/\s+/g, ' ').trim()
      if (WAKE.test(heard) && Date.now() - lastWake > WAKE_DEBOUNCE) {
        lastWake = Date.now()
        diag.wakes++
        const trailing = afterWake(heard)
        markInterimConsumed()
        reset()
        h.onWake(trailing)
      } else if (settled.length > 400) {
        settled = ''
      }
      return
    }

    settled = `${settled} ${fresh}`.replace(/\s+/g, ' ').trim()
    const full = `${settled} ${interim}`.replace(/\s+/g, ' ').trim()
    if (mode === 'guard' && !barged) {
      // While JARVIS is thinking or speaking, only explicit override/wake words
      // ("stop", "wait", "jarvis", "cancel") may interrupt — never let leaked
      // speaker playback trigger a false barge-in and loop back as a command.
      if (!OVERRIDE.test(full)) {
        reset()
        return
      }
      started = true
      barged = true
      h.onSpeechStart()
    } else if (!started) {
      started = true
      h.onSpeechStart()
    }
    diag.dropped = ''
    // Show the whole thought, not just the fragment being spoken now — there
    // may be an earlier half of it held by the assembler.
    const carried = assemble.held()
    h.onPartial(carried ? `${carried} ${full}` : full)
    if (!pttActive) {
      bumpSilence(Boolean(fresh) && !interim)
    }
  }

  const spin = () => {
    if (stopped || running) return
    finalizedUpTo = 0
    consumedByIdx.clear()
    latestInterimByIdx.clear()
    rec = new Ctor()
    rec.continuous = true
    rec.interimResults = true
    activeLang = useStore.getState().sttLang
    rec.lang = activeLang
    rec.onstart = () => {
      running = true
      diag.running = true
      diag.sessions++
      touch()
    }
    rec.onresult = onResult
    rec.onerror = (ev: any) => {
      diag.lastError = String(ev.error ?? '')
      if (ev.error === 'not-allowed' || ev.error === 'service-not-allowed') {
        stopped = true
        diag.running = false
        h.onError('Microphone access was refused — voice input is unavailable.')
      }
    }
    rec.onend = () => {
      running = false
      diag.running = false
      touch()
      rec = null
      if (!stopped) setTimeout(spin, 80)
    }
    try {
      rec.start()
    } catch {
      running = false
      setTimeout(spin, 250)
    }
  }

  spin()

  // The heartbeat. If nothing has been heard from the engine for a while it has
  // gone quiet on us — tear it down and build a fresh one.
  const health = setInterval(() => {
    if (stopped) return
    if (useStore.getState().sttLang !== activeLang && rec) {
      try {
        rec.abort()
      } catch {
        /* ignore */
      }
      return
    }
    const idle = Date.now() - lastAlive
    diag.idleMs = idle
    if (idle < 15000) return
    diag.restarts++
    try {
      rec?.abort()
    } catch {
      /* already gone */
    }
    rec = null
    running = false
    diag.running = false
    touch()
    spin()
  }, 5000)

  return {
    stop: () => {
      stopped = true
      clearInterval(health)
      clearSilence()
      assemble.cancel()
      diag.running = false
      try {
        rec?.abort()
      } catch {
        /* noop */
      }
    },
    setPushToTalk: (active) => {
      pttActive = active
      if (active) clearSilence()
    },
    flush: () => {
      pttActive = false
      clearSilence()
      emit()
      assemble.flush()
    },
    live: () => running,
  }
}
