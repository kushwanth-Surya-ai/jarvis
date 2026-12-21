import { useEffect, useRef } from 'react'
import { Scene } from './scene/Scene'
import { Hud } from './ui/Hud'
import { Ignition } from './ui/Ignition'
import { Diagnostics } from './ui/Diagnostics'
import { useStore, setLiveLevel } from './store'
import { startVoice, WAKE, afterWake, type Voice, type VoiceMode } from './lib/voice'
import { refineVoiceText } from './lib/voiceIntelligence'
import { extractDataWidget, fromBridgeCard, type BridgeCard } from './lib/dataWidgets'
import { createSpeaker, cycleVoice, currentVoiceName } from './lib/tts'
import * as sfx from './lib/sfx'
import * as music from './lib/music'
import * as hands from './lib/hands'
import { listenForClap } from './lib/clap'
import * as camera from './lib/camera'
import * as kokoro from './lib/kokoro'
import { TTS_ENGINE, BRIDGE_HTTP_URL, env } from './config'
import { forTool, attention } from './lib/fillers'
import {
  ask,
  warm,
  interrupt,
  sendPrefetch,
  watchServers,
  watchPanels,
  watchBlades,
  watchCapture,
  watchUi,
  watchConnection,
  connectedLabels,
  usingBridge,
  type Msg,
} from './lib/brain'
import {
  startAnalyser,
  micLevel,
  unlockMicAudio,
  activeMicTrack,
  resetMic,
  selectPreferredMic,
} from './lib/audio'
import { probeCapabilities } from './lib/capabilities'

/**
 * The conversation.
 *
 * This used to be a sequential loop — greet, await a capture, await an answer,
 * repeat — with the microphone opened and closed around each step. That shape
 * cannot be interrupted: while it is awaiting the answer, nothing is listening,
 * so there is no way for the user to get a word in.
 *
 * It is an event machine now. The voice loop runs continuously and pushes
 * events at us; every one of them is legal in every phase. Saying anything at
 * all stops him talking, and whatever you say next becomes the new turn.
 */

/** How long to wait for someone to start speaking after he wakes. Generous:
 *  people say his name and *then* think about what they wanted. */
const AWAIT_SPEECH_MS = 14000

/** After an answer, how long the mic stays open for a follow-up before he
 *  drops back to standby. Long enough that you don't have to say the name
 *  again to continue a thought. */
const FOLLOW_UP_MS = 8000
/** Speech starting this soon after the wake is the tail of "Hey Jarvis". */
const WISPR_WAKE_TAIL_MS = 250
/** After stopping Wispr, how long to wait for its paste before giving up. */
const WISPR_PASTE_TIMEOUT_MS = 8000
const WISPR_STATUS_POLL_MS = 15000
/** After stopping Wispr, how long its paste gets before our own STT answers. */
const WISPR_PASTE_GRACE_MS = 2500
/** Longest silence-free hold while Wispr is live (bridge dismisses at 25s). */
const WISPR_MAX_HOLD_MS = 24000

/** "close now", "Jarvis, hide", "go away please" — hide to the menu bar. */
const CLOSE_WIDGET =
  /^(?:(?:okay|ok|please|hey|jarvis)[,\s]+)*(?:close|hide|minimi[sz]e|go\s+away|dismiss)(?:[,\s]+(?:now|yourself|the\s+widget|widget|jarvis|please))*[.!?]*$/i

/** Loose match: a late Wispr paste of words our own STT already answered. */
function sameWords(a: string, b: string): boolean {
  const words = (t: string) =>
    new Set(t.toLowerCase().replace(/[^a-z0-9\s]/g, '').split(/\s+/).filter(Boolean))
  const x = words(a)
  const y = words(b)
  if (!x.size || !y.size) return false
  let shared = 0
  for (const w of x) if (y.has(w)) shared++
  return shared / Math.max(x.size, y.size) >= 0.5
}

/** A bare "close now" (no "Jarvis") is honoured only this soon after an answer,
 *  so a stray "close" from a TV or another person can't hide the widget. */
const IDLE_CLOSE_WINDOW_MS = 30000

/** Desktop shell bridge (electron/preload.cjs); absent in a plain browser. */
declare global {
  interface Window {
    jarvisShell?: { summon: () => void; hide: () => void }
  }
}

const THINKING_FILLERS = [
  'One moment, sir.',
  'Checking that now.',
  'Just a second.',
]

/** crypto.randomUUID needs a secure context, which a LAN address over plain
 *  http is not. Not worth failing a whole turn over an id. */
const newId = () =>
  globalThis.crypto?.randomUUID?.() ??
  `id${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`

/** The same mishearings voice.ts accepts for the wake word — otherwise a turn
 *  that woke him as "travis" gets that word sent on to the model as a question. */
const NAME = '(?:jarvis|jarvys|jervis|travis|jarviss|java\'s|jarv)'
/** A bare vocative — "Jarvis", "hey jarvis" — with nothing asked. */
const BARE_NAME = new RegExp(`^(?:hey|hi|ok|okay|yo)?\\s*${NAME}[\\s,.!?]*$`, 'i')
/** A leading vocative on a real command: "Jarvis, what's the weather". */
const LEADING_NAME = new RegExp(`^(?:hey|hi|ok|okay|yo)?\\s*${NAME}\\b[\\s,.:!?-]*`, 'i')

export default function App() {
  const store = useStore
  const phase = useStore((s) => s.phase)
  const history = useRef<Msg[]>([])
  const speaker = useRef<ReturnType<typeof createSpeaker> | null>(null)
  const voice = useRef<Voice | null>(null)

  /**
   * Monotonic turn counter. Every await in a turn checks it on the way out:
   * if it has moved, that turn was superseded by a barge-in and must not touch
   * the phase, the speaker, or the busy state on its way to the floor.
   */
  const turn = useRef(0)
  const booting = useRef(false)
  const spaceHeld = useRef(false)
  const idleTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const voicePoll = useRef<ReturnType<typeof setInterval> | null>(null)
  const prefetchTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const thinkingFillerIdx = useRef(0)
  const wisprControlHeld = useRef(false)
  const wisprHeardSpeech = useRef(false)
  const wisprArmedAt = useRef(0)
  const wisprVerifyTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  /** Wispr failed to start this turn: the built-in voice owns the command. */
  const wisprBypass = useRef(false)
  /** When the last answer finished; gates the bare "close now" command. */
  const lastAnswerAt = useRef(0)
  /** Wispr was stopped and its paste is due before this time (0 = none). */
  const wisprPasteDue = useRef(0)
  const wisprFallbackTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  /** Our STT already answered this turn; a late Wispr paste of it is a dupe. */
  const wisprFallbackSaid = useRef({ text: '', until: 0 })

  const clearWisprFallback = () => {
    if (wisprFallbackTimer.current) clearTimeout(wisprFallbackTimer.current)
    wisprFallbackTimer.current = null
    wisprPasteDue.current = 0
  }

  const releaseWisprControl = (dismiss = false) => {
    if (wisprVerifyTimer.current) {
      clearTimeout(wisprVerifyTimer.current)
      wisprVerifyTimer.current = null
    }
    wisprHeardSpeech.current = false
    if (wisprControlHeld.current) {
      wisprControlHeld.current = false
      store.getState().setWispr({ active: false })
      void fetch(`${BRIDGE_HTTP_URL}${dismiss ? '/wispr/dismiss' : '/wispr/stop'}`, {
        method: 'POST',
      }).catch(() => {})
      // Watchdog: after a stop, Wispr pastes the text and submitText() clears
      // this. If the paste never lands (window lost focus, Wispr hiccup), drop
      // back to wake-listening instead of sitting in 'listening' forever.
      if (!dismiss) {
        wisprPasteDue.current = Date.now() + WISPR_PASTE_GRACE_MS
        clearIdle()
        idleTimer.current = setTimeout(goDormant, WISPR_PASTE_TIMEOUT_MS)
      }
    }
  }

  /** Re-read Wispr Flow's state; launched/quit/permission changes apply live. */
  const refreshWispr = () =>
    fetch(`${BRIDGE_HTTP_URL}/wispr/status`)
      .then((r) => r.json())
      .then((st: { trusted?: boolean; wisprRunning?: boolean }) => {
        const running = Boolean(st.wisprRunning)
        store.getState().setWispr({
          running,
          trusted: Boolean(st.trusted),
          mode: running ? 'wispr-only' : 'builtin',
        })
      })
      .catch(() => {})

  // -- helpers --------------------------------------------------------------

  const clearIdle = () => {
    if (idleTimer.current) clearTimeout(idleTimer.current)
    idleTimer.current = null
  }

  const silence = () => {
    speaker.current?.cancel()
    speaker.current = null
  }

  const goDormant = () => {
    clearIdle()
    silence()
    releaseWisprControl(true)
    clearWisprFallback()
    wisprBypass.current = false
    turn.current++
    const s = store.getState()
    s.setCaption('')
    s.setDraft('', false)
    s.setActiveTool(null)
    music.working(false)
    music.duck(false)
    sfx.duck(false)
    s.setPhase('dormant')
  }

  /** Open the mic and wait. `window` is how long before he gives up. */
  const listen = (window: number) => {
    clearIdle()
    const s = store.getState()
    s.setCaption('')
    s.setPhase('listening')
    sfx.play('listen')
    idleTimer.current = setTimeout(goDormant, window)
  }

  /** Hide to the menu bar and go back to waiting for "Hey Jarvis". */
  const closeToTray = () => {
    goDormant()
    window.jarvisShell?.hide()
  }

  // -- one turn -------------------------------------------------------------

  const preloadImage = (url?: string) =>
    new Promise<void>((resolve) => {
      if (!url) {
        resolve()
        return
      }
      const img = new Image()
      const timer = setTimeout(resolve, 1800)
      img.onload = () => {
        clearTimeout(timer)
        resolve()
      }
      img.onerror = () => {
        clearTimeout(timer)
        resolve()
      }
      img.src = url
    })

  const respond = async (said: string): Promise<void> => {
    if (CLOSE_WIDGET.test(said.trim())) {
      closeToTray()
      return
    }
    const mine = ++turn.current
    const stale = () => mine !== turn.current

    clearIdle()
    const s = store.getState()
    // Last turn's panels and blades go now, before the new answer starts
    // putting its own up. Anything the model marked sticky survives.
    s.clearPanels()
    s.clearBlades()
    s.setDataWidget(null)
    s.setCaption('')
    s.pushTurn({ id: newId(), role: 'user', text: said })
    s.setPhase('thinking')

    const t0 = performance.now()
    let tCardReady = 0
    let tFirstVoice = 0
    let maxHoldTimer: ReturnType<typeof setTimeout> | null = null
    let pendingRevealWidget: ReturnType<typeof fromBridgeCard> | null = null

    const revealCardNow = (reason: string) => {
      if (stale()) return
      if (maxHoldTimer) {
        clearTimeout(maxHoldTimer)
        maxHoldTimer = null
      }
      const cur = pendingRevealWidget ?? store.getState().dataWidget
      if (cur && cur.revealed === false) {
        const revealed = { ...cur, revealed: true }
        pendingRevealWidget = revealed
        store.getState().setDataWidget(revealed)
        const now = performance.now()
        const delta = tFirstVoice ? Math.round(tFirstVoice - now) : 0
        if (Math.abs(delta) > 300) {
          console.warn(`[sync] card-voice delta=${delta}ms (${reason})`)
        } else {
          console.info(`[sync] card-voice delta=${delta}ms (${reason})`)
        }
      }
    }

    const spk = createSpeaker({
      onFirstAudio: () => {
        if (stale()) return
        tFirstVoice = performance.now()
        revealCardNow('voice-start')
      },
    })
    speaker.current = spk
    sfx.duck(true)
    music.duck(true)

    const turnId = newId()
    let started = false
    let filled = false

    const thinkingTimer = setTimeout(() => {
      if (stale() || started || filled) return
      if (store.getState().phase !== 'thinking') return
      filled = true
      const line = THINKING_FILLERS[thinkingFillerIdx.current % THINKING_FILLERS.length]
      thinkingFillerIdx.current += 1
      spk.say(line)
    }, 2500)

    try {
      const bladesBefore = store.getState().blades.length
      const { text } = await ask(said, history.current, {
        onCard: (card: BridgeCard) => {
          if (stale()) return
          tCardReady = performance.now()
          const dw = fromBridgeCard(card)
          // Show skeleton/title immediately if voice hasn't started yet
          if (!tFirstVoice) {
            pendingRevealWidget = { ...dw, revealed: false }
            store.getState().setDataWidget(pendingRevealWidget)
          }
          void preloadImage(dw.imageUrl).then(() => {
            if (stale()) return
            const withImg = { ...dw, revealed: Boolean(tFirstVoice) }
            pendingRevealWidget = withImg
            store.getState().setDataWidget(withImg)
            if (tFirstVoice) {
              const delta = Math.round(tFirstVoice - performance.now())
              console.info(`[sync] card-after-voice delta=${delta}ms (tCard=${Math.round(tCardReady - t0)}ms)`)
            } else if (!maxHoldTimer) {
              maxHoldTimer = setTimeout(() => revealCardNow('max-hold-1200ms'), 1200)
            }
          })
        },
        onText: (delta) => {
          if (stale()) return
          if (!started) {
            started = true
            clearTimeout(thinkingTimer)
            store.getState().setPhase('speaking')
            // The answer arriving is what ends the tool phase — a timer would
            // clear the readout while a slow tool was still running.
            store.getState().setActiveTool(null)
            music.working(false)
            store.getState().pushTurn({ id: turnId, role: 'jarvis', text: '' })
          }
          store.getState().appendToLastTurn(delta)
          spk.push(delta)
        },
        onTool: (name) => {
          if (stale()) return
          // Only claim the tooling phase while he has nothing to say yet.
          // Setting it unconditionally pinned the machine in 'tooling' for the
          // rest of any answer that called a tool after it started talking,
          // which also broke the reactor's lip-sync for the remainder.
          if (!started) {
            clearTimeout(thinkingTimer)
            store.getState().setPhase('tooling')
          }
          store.getState().setActiveTool(name)
          sfx.play('tool')
          music.working(true)
          // Say something the moment work starts — a tool can take ten seconds
          // and silence that long reads as a crash. Once per turn only; a
          // chain of five tools shouldn't produce five apologies.
          if (!filled && !started) {
            filled = true
            spk.say(forTool(name))
          }
        },
      })

      if (stale()) return

      if (text && store.getState().blades.length === bladesBefore && !pendingRevealWidget) {
        const dw = extractDataWidget(said, text)
        if (dw) {
          await preloadImage(dw.imageUrl)
          if (!stale()) store.getState().setDataWidget({ ...dw, revealed: true })
        }
      }

      // The bridge keeps conversation state in its own session, so history is
      // only threaded through on the direct path.
      if (!usingBridge) {
        history.current.push({ role: 'user', content: said })
        history.current.push({ role: 'assistant', content: text || '…' })
        if (history.current.length > 16) {
          history.current = history.current.slice(-16)
        }
      }

      await spk.end()
      if (stale()) return
      sfx.play('done')
    } catch (err) {
      if (stale()) return
      console.error(err)
      sfx.play('error')
      store
        .getState()
        .setError(err instanceof Error ? err.message : 'Something went wrong.')
    } finally {
      clearTimeout(thinkingTimer)
      if (maxHoldTimer) clearTimeout(maxHoldTimer)
      if (!stale()) {
        lastAnswerAt.current = Date.now()
        speaker.current = null
        sfx.duck(false)
        music.duck(false)
        store.getState().setActiveTool(null)
        music.working(false)
        // In Wispr-only mode, drop back to dormant wake-listening right away
        // so "Hey Jarvis" immediately reactivates Wispr Flow on the next turn.
        const w = store.getState().wispr
        if (w.enabled && w.running) {
          goDormant()
        } else {
          // Stay open. Having to say his name again to add one more sentence is
          // the difference between a conversation and a vending machine.
          listen(FOLLOW_UP_MS)
        }
      }
    }
  }

  // -- voice events ---------------------------------------------------------

  /** What the voice loop should do with what it hears, derived from phase. */
  const mode = (): VoiceMode => {
    switch (store.getState().phase) {
      case 'offline':
      case 'boot':
      case 'thinking':
      case 'tooling':
        return 'deaf'
      case 'dormant':
        return 'wake'
      case 'waking':
      case 'listening':
        return 'command'
      default:
        return 'guard' // speaking
    }
  }

  const onWake = (trailing: string) => {
    const phase = store.getState().phase
    if (
      phase === 'offline' ||
      phase === 'boot' ||
      phase === 'thinking' ||
      phase === 'tooling'
    ) {
      return
    }
    if (phase === 'speaking') {
      silence()
      turn.current++
      interrupt()
      sfx.duck(false)
      music.duck(false)
    }

    // "Jarvis, close now" in one breath: don't flash the widget up first.
    if (trailing && CLOSE_WIDGET.test(trailing.trim())) {
      closeToTray()
      return
    }
    // From any Space or screen: bring the widget forward and take focus
    // before Wispr starts, so what it types lands in Jarvis.
    window.jarvisShell?.summon()

    store.getState().setError(null)
    store.getState().setCaption('')
    sfx.play('wake')

    // "Jarvis, what's happening in AI this week" in one breath. Waiting for a
    // greeting he didn't need is the most common way an assistant wastes time.
    if (trailing) {
      const refined = refineVoiceText(trailing)
      if (refined) {
        void respond(refined)
        return
      }
    }

    store.getState().setPhase('waking')

    const w = store.getState().wispr
    wisprBypass.current = false
    if (w.enabled && w.running && w.trusted) {
      // Do not play spoken greeting while Wispr Flow hands-free starts listening.
      wisprHeardSpeech.current = false
      wisprArmedAt.current = Date.now() + WISPR_WAKE_TAIL_MS
      wisprControlHeld.current = true
      store.getState().setWispr({ active: true })
      // Wispr pastes into whatever has focus — take it now, not on the next
      // React render, so the first words land in the bar.
      window.focus()
      ;(document.querySelector('.wispr-input') as HTMLInputElement | null)?.focus({
        preventScroll: true,
      })
      // Fail over to the built-in voice: release the hold, re-read status so
      // onUtterance stops treating input as wake-only, and keep listening.
      const fallBack = () => {
        if (!wisprControlHeld.current) return
        wisprBypass.current = true
        wisprControlHeld.current = false
        wisprHeardSpeech.current = false
        store.getState().setWispr({ active: false, running: false, mode: 'builtin' })
        void refreshWispr()
        listen(AWAIT_SPEECH_MS)
      }
      void fetch(`${BRIDGE_HTTP_URL}/wispr/start`, { method: 'POST' })
        .then((r) => r.json())
        .then((res: { ok?: boolean }) => {
          if (!res.ok) fallBack()
        })
        .catch(fallBack)
      listen(AWAIT_SPEECH_MS)
      return
    }

    // Answer to his name. Deliberately NOT awaited any more: the microphone is
    // already open and the echo filter knows his voice, so the user can talk
    // straight over the greeting instead of waiting it out.
    const greeting = createSpeaker()
    speaker.current = greeting
    greeting.say(attention())
    void greeting.end()

    listen(AWAIT_SPEECH_MS)
  }

  /**
   * Someone started talking. This is the whole point of the rewrite: he stops,
   * immediately, whatever he was doing.
   */
  const onSpeechStart = () => {
    clearIdle()
    const s = store.getState()
    const phase = s.phase
    s.setTranscribing(false)
    if (phase === 'offline' || phase === 'boot') return
    if (phase === 'dormant' && !spaceHeld.current) return
    if (wisprControlHeld.current && Date.now() >= wisprArmedAt.current) {
      wisprHeardSpeech.current = true
    }

    const wasBusy =
      phase === 'thinking' || phase === 'tooling' || phase === 'speaking'

    silence()
    if (wasBusy) {
      // Abandon the answer in flight. The turn counter moves in respond()'s
      // replacement; bumping it here covers the case where nothing replaces it.
      turn.current++
      interrupt()
      store.getState().setActiveTool(null)
      music.working(false)
      sfx.duck(false)
      music.duck(false)
    }
    store.getState().setPhase('listening')
    // Re-arm rather than leave no timer: a segment that transcribes to nothing
    // used to strand him in 'listening' for good, deaf to everything but noise.
    idleTimer.current = setTimeout(
      goDormant,
      wisprControlHeld.current ? WISPR_MAX_HOLD_MS : AWAIT_SPEECH_MS,
    )
  }

  const tryHandleClearChat = (raw: string): boolean => {
    const cleaned = raw.replace(LEADING_NAME, '').trim()
    const CLEAR_CHAT =
      /^(?:(?:okay|ok|please)[,\s]+)*(?:clear|wipe)(?:\s+(?:all|every)(?:\s+of)?)?(?:\s+(?:it|that|this|the\s+chat|chat|conversation|the\s+history|history|screen|transcript|everything|all))?(?:\s+off)?[.!?]*$/i
    if (!CLEAR_CHAT.test(cleaned)) return false
    const s = store.getState()
    s.setDraft('', false)
    s.setCaption('')
    s.setDataWidget(null)
    s.clearScreen('transcript')
    if (spaceHeld.current) {
      clearIdle()
      s.setPhase('listening')
    } else {
      goDormant()
    }
    return true
  }

  const onUtterance = (text: string) => {
    const s = store.getState()
    const phase = s.phase
    s.setTranscribing(false)
    if (phase === 'offline' || phase === 'boot') return
    if (phase === 'dormant' && !spaceHeld.current) return

    // People keep using his name as a vocative once they're already talking to
    // him. Strip it rather than sending "jarvis" to the model as a question.
    if (BARE_NAME.test(text)) {
      onWake('')
      return
    }
    if (s.wispr.enabled && s.wispr.running && !wisprBypass.current) {
      if (/^(?:stop|cancel|quiet|enough|shut\s+up)[.!?]*$/i.test(text.trim())) {
        goDormant()
        return
      }
      if (CLOSE_WIDGET.test(text.trim())) {
        closeToTray()
        return
      }
      // Our own transcript of the words Wispr was dictating. Wispr's paste is
      // preferred; this answers only if the paste hasn't landed in time
      // (Jarvis not focused, Wispr slow or stuck).
      if (wisprPasteDue.current) {
        const backup = refineVoiceText(text.replace(LEADING_NAME, '').trim())
        if (!backup) return
        if (wisprFallbackTimer.current) clearTimeout(wisprFallbackTimer.current)
        wisprFallbackTimer.current = setTimeout(
          () => {
            wisprFallbackTimer.current = null
            if (!wisprPasteDue.current) return // the paste won
            wisprPasteDue.current = 0
            wisprFallbackSaid.current = { text: backup, until: Date.now() + 8000 }
            void respond(backup)
          },
          Math.max(0, wisprPasteDue.current - Date.now()),
        )
        return
      }
      // "Hey Jarvis …" goes through onWake: it summons the widget and, with no
      // trailing command, starts Wispr again.
      if (WAKE.test(text)) {
        onWake(afterWake(text))
        return
      }
      // Wispr is not live, so nothing else is taking the words: answer them
      // with the built-in voice rather than ignoring everything but the name.
    }
    const said = text.replace(LEADING_NAME, '').trim()
    if (!said) {
      listen(AWAIT_SPEECH_MS)
      return
    }

    const CLEAR_DRAFT =
      /^(?:delete(?:\s+(?:it|that|this|all))?|erase(?:\s+(?:it|that|this))?|scratch\s+that|never\s*mind|cancel(?:\s+(?:it|that))?)[.!?]*$/i

    if (tryHandleClearChat(said)) {
      return
    }

    if (CLEAR_DRAFT.test(said)) {
      const s = store.getState()
      s.setDraft('', false)
      s.setCaption('')
      if (spaceHeld.current) {
        clearIdle()
        s.setPhase('listening')
      } else {
        listen(AWAIT_SPEECH_MS)
      }
      return
    }

    const refined = refineVoiceText(said)
    if (!refined) {
      listen(AWAIT_SPEECH_MS)
      return
    }
    void respond(refined)
  }

  const submitText = (raw: string) => {
    const text = raw.trim()
    if (!text) return
    const dupe = wisprFallbackSaid.current
    if (Date.now() < dupe.until && sameWords(text, dupe.text)) return
    clearWisprFallback()
    releaseWisprControl()
    const p = store.getState().phase
    if (p === 'offline' || p === 'boot') return
    clearIdle()
    store.getState().setError(null)
    store.getState().setCaption('')
    store.getState().setDraft('', false)
    if (tryHandleClearChat(text)) return
    if (p === 'thinking' || p === 'tooling' || p === 'speaking') {
      turn.current++
      interrupt()
      silence()
      store.getState().setActiveTool(null)
      music.working(false)
      sfx.duck(false)
      music.duck(false)
    }
    void respond(text)
  }

  const onPartial = (text: string) => {
    const st = store.getState()
    const existing = st.awaitingApproval ? st.draftText.trim() : ''
    const combined = existing ? `${existing} ${text}` : text
    st.setCaption(combined)
    if (spaceHeld.current && combined.trim().length >= 3) {
      if (prefetchTimer.current) clearTimeout(prefetchTimer.current)
      const q = combined.trim()
      prefetchTimer.current = setTimeout(() => {
        prefetchTimer.current = null
        if (spaceHeld.current) sendPrefetch(q)
      }, 150)
    }
  }

  const onTranscribing = (busy: boolean) => {
    store.getState().setTranscribing(busy)
    if (busy) clearIdle()
  }

  // -- power on -------------------------------------------------------------

  const powerOn = async () => {
    // The ignition button and the space bar can both land here, and the phase
    // only moves after the first await — so without this a double press boots
    // twice, arming two voice loops and two download polls.
    if (booting.current) return
    booting.current = true

    try {
      await ignite()
    } catch (err) {
      // The guard must not outlive a failed boot. Audio unlock can be refused,
      // the microphone prompt dismissed, the bridge unreachable at the wrong
      // moment — and with the flag still latched the ignition button was dead
      // for the rest of the page, recoverable only by reloading. Reset it and
      // put the button back so the user can simply press it again.
      booting.current = false
      console.error('[jarvis] power-up failed:', err)
      store.getState().setPhase('offline')
      store
        .getState()
        .setError(
          err instanceof Error
            ? `Power-up failed: ${err.message}`
            : 'Power-up failed. Click to try again.',
        )
    }
  }

  const ignite = async () => {
    const s = store.getState()

    // Must happen inside the click handler — browsers won't start an
    // AudioContext or speech synthesis without a user gesture.
    try {
      unlockMicAudio()
    } catch {
      /* AudioContext unavailable in headless/non-browser env */
    }
    await sfx.unlockAudio()
    music.enable()
    music.startAmbient()

    watchServers((servers) => store.getState().setConnected(servers))
    watchPanels((panel) => store.getState().pushPanel(panel))
    watchBlades((blade) => store.getState().pushBlade(blade))

    /**
     * JARVIS asking to see something.
     *
     * Announced on screen for as long as it takes, with whatever he said he was
     * looking for. The camera's own light is on too, but a hardware light that
     * appears with no explanation is exactly the thing that makes people
     * distrust an assistant — so the interface says it before they have to ask.
     */
    watchCapture(async (req) => {
      const note =
        req.mode === 'watch'
          ? req.when === 'past'
            ? req.reason || 'reviewing the last few seconds'
            : `${req.reason || 'watching'} · ${req.seconds}s`
          : req.reason || 'taking a look'
      store.getState().setLooking(note)

      // The past is only available if something has been remembering it, and
      // that only happens while the camera is on screen. Answering plainly
      // beats opening the camera and recording the next few seconds instead,
      // which is a different question from the one that was asked.
      if (req.mode === 'watch' && req.when === 'past' && camera.bufferedSeconds() < 1) {
        store.getState().setLooking(null)
        return {
          error:
            'There is no recent footage — the camera has to be open on screen ' +
            'for me to remember what just happened. Ask me to open the camera, ' +
            'and I can watch from then on.',
        }
      }

      // Held for the whole capture. Without this the stream can be torn down by
      // whoever else was using it half way through a six-second watch.
      let held = false
      try {
        await camera.holdCamera()
        held = true
        if (req.mode === 'look') return camera.grabFrame()
        if (req.when === 'past') {
          const grid = camera.recentGrid(req.seconds, 9)
          return grid ?? { error: 'There is not enough recent footage to review.' }
        }
        return await camera.watchAhead(req.seconds, 9)
      } catch (err) {
        return {
          error:
            (err as DOMException)?.name === 'NotAllowedError'
              ? 'The camera is not permitted, so I cannot see anything.'
              : `The camera could not be read: ${(err as Error)?.message ?? err}`,
        }
      } finally {
        if (held) camera.releaseCamera()
        store.getState().setLooking(null)
      }
    })

    // The interface is JARVIS's to drive. These arrive out of band, pushed
    // mid-turn the way panels are, so a command can retint the reactor or put
    // something into orbit while he is still speaking the sentence about it.
    watchUi((op, args) => {
      const s = store.getState()
      const a = (args ?? {}) as Record<string, never>
      switch (op) {
        case 'patch':
          s.applyUi(args)
          break
        case 'orbit':
          if (a.action === 'add') s.addOrbit(args)
          else if (a.action === 'remove') s.removeOrbit(String(a.id))
          else s.clearOrbits()
          break
        case 'effect':
          s.fireEffect(a.kind)
          break
        case 'reset':
          s.resetUi()
          break
        case 'screen':
          s.clearScreen(a.what ?? 'all')
          break
        default:
          console.warn('[jarvis] unknown ui op:', op, args)
      }
    })
    // In bridge mode the conversation lives in the agent session, which is tied
    // to the socket — so a drop silently wipes his memory while the transcript
    // on screen still shows it. Better to say so than to let him quietly forget.
    watchConnection((state) => {
      if (state === 'lost') {
        store.getState().setError('Bridge connection lost — reconnecting.')
      } else if (state === 'reconnected') {
        store
          .getState()
          .setError('Bridge reconnected. The previous conversation was not kept.')
      }
    })
    const warming = warm().catch((err: Error) => s.setError(err.message))

    if (!usingBridge && !env.anthropicKey) {
      s.setError(
        'No Anthropic API key — copy .env.example to .env.local and set VITE_ANTHROPIC_API_KEY.',
      )
    }

    // Pull the neural voice down during the boot sequence so the first
    // "Hey Jarvis" isn't waiting on an 86MB download. Deliberately not awaited
    // — if it's slow, JARVIS comes up on the system voice and swaps over the
    // moment the model is ready.
    if (TTS_ENGINE === 'kokoro') {
      void kokoro.load()
      voicePoll.current = setInterval(() => {
        const p = kokoro.loadProgress()
        if (kokoro.isReady() || kokoro.isUnavailable()) {
          store.getState().setBootNote('')
          if (voicePoll.current) clearInterval(voicePoll.current)
          voicePoll.current = null
        } else if (p > 0 && p < 1) {
          store.getState().setBootNote(`voice ${Math.round(p * 100)}%`)
        }
      }, 200)
    }

    await warming
    store.getState().setConnected(connectedLabels())

    // The analyser is what makes the reactor pulse with your voice. It needs a
    // getUserMedia stream; speech recognition does not, and gets its own. So a
    // failure here costs the animation and nothing else — saying "voice input
    // is unavailable" was both alarming and untrue.
    try {
      await startAnalyser()
    } catch {
      console.warn(
        '[jarvis] no microphone stream — the reactor will not pulse with your ' +
          'voice. Speech recognition is unaffected.',
      )
    }

    // Ask the bridge which speech engines exist before the loop starts, so the
    // first turn already uses ElevenLabs when a key is present and the browser
    // fallback when it is not — no flag, no reload. The HUD label is set only
    // after this resolves, or it always reports the browser fallback voice
    // even when ElevenLabs is the one actually about to speak.
    await probeCapabilities()
    store.getState().setVoice(currentVoiceName())

    void refreshWispr()
    // Keep it live: Wispr launched after Jarvis, or Accessibility granted
    // later, used to be ignored until a reload.
    setInterval(() => {
      if (!wisprControlHeld.current) void refreshWispr()
    }, WISPR_STATUS_POLL_MS)

    // One voice loop, restarted only when the microphone goes away.
    const voiceHandlers: Parameters<typeof startVoice>[0] = {
      mode,
      onWake,
      onSpeechStart,
      onPartial,
      onTranscribing,
      onEndCapture: () => {
        if (wisprControlHeld.current) {
          // Only stop Wispr Flow after real post-wake speech was heard (the
          // tail of "Hey Jarvis" itself is excluded by WISPR_WAKE_TAIL_MS).
          // That segment is still transcribed by us, as the backup answer.
          if (wisprHeardSpeech.current) {
            releaseWisprControl(false)
            return false
          }
          return true
        }
        return false
      },
      onUtterance,
      // "close now" works without "Jarvis" first, right after he answers.
      onIdleCommand: (text: string) => {
        if (Date.now() - lastAnswerAt.current > IDLE_CLOSE_WINDOW_MS) return false
        if (!CLOSE_WIDGET.test(text.trim())) return false
        closeToTray()
        return true
      },
      onError: (message: string) => {
        store.getState().setError(message)
      },
    }
    voice.current = await startVoice(voiceHandlers)

    // Buds put in their case, a phone walking away, a device switched in
    // System Settings: the open track dies and nothing used to reopen one.
    let restarting = false
    const restartVoice = async (why: string) => {
      if (restarting) return
      restarting = true
      console.warn(`[jarvis] restarting voice loop: ${why}`)
      try {
        voice.current?.stop()
        resetMic()
        voice.current = await startVoice(voiceHandlers)
        watchTrack()
      } finally {
        restarting = false
      }
    }
    const watchTrack = () => {
      activeMicTrack()?.addEventListener('ended', () => void restartVoice('mic track ended'), {
        once: true,
      })
    }
    watchTrack()
    let deviceTimer: ReturnType<typeof setTimeout> | null = null
    navigator.mediaDevices?.addEventListener?.('devicechange', () => {
      if (deviceTimer) clearTimeout(deviceTimer)
      deviceTimer = setTimeout(async () => {
        const track = activeMicTrack()
        if (!track || track.readyState !== 'live') {
          void restartVoice('mic gone')
          return
        }
        const inputs = (await navigator.mediaDevices.enumerateDevices()).filter(
          (d) => d.kind === 'audioinput',
        )
        const builtIn = selectPreferredMic(inputs)
        const onBuiltIn = inputs.some((d) => d.deviceId === builtIn && d.label === track.label)
        if (builtIn && !onBuiltIn) void restartVoice(`switching to built-in mic from ${track.label}`)
      }, 800)
    })

    store.getState().setPhase('dormant')
  }

  // -- clap to start --------------------------------------------------------

  /**
   * A clap brings him up, as an alternative to the button.
   *
   * Only while the ignition screen is showing, and torn down the moment he
   * boots — the microphone is about to belong to the voice loop, and two
   * analysers arguing over the same stream is how you get an assistant that
   * hears half of what you say.
   *
   * Deliberately silent about failure. If the microphone is refused, or has not
   * been granted yet, the button is still right there; announcing an error
   * about a feature nobody asked for would be worse than quietly doing without.
   */
  useEffect(() => {
    if (phase !== 'offline') return
    let live: { stop: () => void } | null = null
    let gone = false
    void listenForClap(() => {
      if (!gone) void powerOn()
    }).then((l) => {
      if (gone) l.stop()
      else live = l
    })
    return () => {
      gone = true
      live?.stop()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase])

  // -- level pump + keys ----------------------------------------------------

  useEffect(() => {
    let raf = 0

    const pump = () => {
      const st = store.getState()
      // While speaking, follow JARVIS's own output rather than the mic, so the
      // orb lip-syncs instead of reacting to room noise.
      const lvl =
        st.phase === 'speaking' && speaker.current
          ? speaker.current.level()
          : micLevel()
      setLiveLevel(lvl)
      raf = requestAnimationFrame(pump)
    }
    pump()

    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA') return

      if (store.getState().awaitingApproval) {
        if (e.key === 'Enter' && !e.shiftKey) {
          e.preventDefault()
          submitText(store.getState().draftText)
          return
        }
        if (e.key === 'Escape') {
          e.preventDefault()
          goDormant()
          return
        }
      }

      // V auditions the next British voice installed on this machine. Which
      // ones exist varies per Mac, so hearing them beats trusting a ranking.
      // Bare V only — ⌘V and ⌃V are paste, and swallowing those was rude.
      if (
        e.key === 'v' &&
        !e.repeat &&
        !e.metaKey &&
        !e.ctrlKey &&
        !e.altKey
      ) {
        e.preventDefault()
        const name = cycleVoice()
        store.getState().setVoice(name)
        silence()
        const demo = createSpeaker()
        speaker.current = demo
        demo.say(`Voice set to ${name.replace(/\(.*?\)/g, '').trim()}. At your service, sir.`)
        void demo.end()
        return
      }

      // G puts the camera on and starts tracking hands. Off by default and
      // never implicit: a webcam that turns itself on because an interface
      // thought it might be useful is not a trade anyone agreed to.
      if (e.key === 'g' && !e.repeat && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault()
        const on = store.getState().gestures
        if (on) {
          hands.disableHands()
          store.getState().setGestures(false)
        } else {
          store.getState().setError(null)
          void hands
            .enableHands()
            .then(() => store.getState().setGestures(true))
            .catch((err: Error) => {
              store.getState().setGestures(false)
              store
                .getState()
                .setError(
                  err?.name === 'NotAllowedError'
                    ? 'Camera access denied — gesture control is unavailable.'
                    : `Gesture control failed to start: ${err?.message ?? err}`,
                )
            })
        }
        return
      }

      // T speaks a fixed line, bypassing the wake word, the recogniser and the
      // model entirely. When "I can't hear him" is the report, this is the one
      // keypress that separates a broken voice engine from a broken voice loop
      // — and it prints the verdict rather than making you infer it.
      if (e.key === 't' && !e.repeat && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault()
        silence()
        const t = createSpeaker()
        speaker.current = t
        t.say('Audio test. If you can hear this, speech output is working, sir.')
        void t.end().then(() => {
          const d = (window as unknown as Record<string, Record<string, unknown>>).__tts
          console.info('[jarvis] audio test →', d)
          if (d && d.started === 0 && d.rescued === 0) {
            store.getState().setError(
              `No sound produced. engine=${d.engine} voice=${d.voice} error=${d.lastError || 'none'}`,
            )
          }
        })
        return
      }

      // Escape stands the whole thing down — the one thing the old build had
      // no key for at all.
      if (e.key === 'Escape') {
        e.preventDefault()
        if (store.getState().phase !== 'offline') goDormant()
        return
      }

      // Space starts a turn without the wake word.
      if (e.code !== 'Space' || e.repeat) return
      e.preventDefault()

      const phase = store.getState().phase
      if (phase === 'offline') {
        void powerOn()
      } else if (phase === 'boot') {
        /* ignore — the boot sequence owns the phase until it finishes */
      } else if (
        phase === 'thinking' ||
        phase === 'tooling' ||
        phase === 'speaking'
      ) {
        onSpeechStart()
        listen(AWAIT_SPEECH_MS)
      } else {
        onWake('')
      }
    }

    window.addEventListener('keydown', onKey)

    const params = new URLSearchParams(window.location.search)
    if (params.get('autostart') === '1') {
      void powerOn()
      const unlockOnce = () => {
        void sfx.unlockAudio()
        window.removeEventListener('pointerdown', unlockOnce)
      }
      window.addEventListener('pointerdown', unlockOnce, { once: true })
    }

    return () => {
      cancelAnimationFrame(raf)
      window.removeEventListener('keydown', onKey)
      clearIdle()
      if (prefetchTimer.current) clearTimeout(prefetchTimer.current)
      if (voicePoll.current) clearInterval(voicePoll.current)
      voice.current?.stop()
      speaker.current?.cancel()
      // The camera must not outlive the page that turned it on.
      hands.disableHands()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  return (
    <>
      <Scene />
      <Hud onSubmitText={submitText} />
      <Diagnostics />
      <Ignition onStart={() => void powerOn()} />
    </>
  )
}
