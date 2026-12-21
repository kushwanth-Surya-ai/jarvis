import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { readFile, unlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { tsImport } from 'tsx/esm/api'

const execFileAsync = promisify(execFile)
const audio = await tsImport('../src/lib/audio.ts', import.meta.url)
const voice = await tsImport('../src/lib/voice.ts', import.meta.url)
const {
  WAKE,
  afterWake,
  isEcho,
  formatUtterance,
  makeAssembler,
  startBridgeVoice,
  diag,
} = voice

test('selectHardwareMic skips virtual loopback devices like BlackHole in favor of hardware mics', () => {
  const id = audio.selectHardwareMic([
    { deviceId: 'default', label: 'Default - BlackHole 2ch (Virtual)' },
    { deviceId: 'bh-2ch', label: 'BlackHole 2ch (Virtual)' },
    { deviceId: 'mb-mic', label: 'MacBook Air Microphone (Built-in)' },
  ])
  assert.equal(id, 'mb-mic')
})

test('WAKE and afterWake handle wake phrases, trailing commands, and possessives', () => {
  assert.equal(WAKE.test('Hey Jarvis'), true)
  assert.equal(WAKE.test('Jarvis, what time is it?'), true)
  assert.equal(WAKE.test('ok travis open safari'), true)
  assert.equal(WAKE.test("Jarvis's job is done"), false)
  assert.equal(WAKE.test('What is the weather today'), false)

  assert.equal(afterWake('Hey Jarvis, what time is it?'), 'what time is it?')
  assert.equal(afterWake('Jarvis'), '')
})

test('isEcho filters speaker playback while preserving user override commands', () => {
  const spoken = 'The current temperature in Hyderabad is twenty eight degrees Celsius.'
  assert.equal(isEcho('temperature in Hyderabad twenty eight degrees', spoken), true)
  assert.equal(isEcho('stop', 'Please say stop to abort.'), false)
  assert.equal(isEcho('Jarvis wait', spoken), false)
  assert.equal(isEcho('What about the second one?', spoken), false)
})

test('formatUtterance cleans fillers, stutters, self-corrections, and punctuation', () => {
  assert.equal(formatUtterance('um uh what is the time'), 'What is the time?')
  assert.equal(formatUtterance('open chrome no wait open safari'), 'Open safari.')
  assert.equal(formatUtterance('check check vs code'), 'Check VS Code.')
  assert.equal(formatUtterance('call J. A. I.'), 'Call JAI.')
  assert.equal(formatUtterance('call j a i'), 'Call JAI.')
})

test('makeAssembler holds incomplete trailing clauses and emits completed utterances', async () => {
  const emitted = []
  const partials = []
  const asm = makeAssembler({
    emit: (t) => emitted.push(t),
    partial: (t) => partials.push(t),
  })

  asm.feed('what is the weather in', false)
  assert.equal(emitted.length, 0)
  assert.equal(partials.at(-1), 'what is the weather in')

  asm.feed('Hyderabad', false)
  await new Promise((r) => setTimeout(r, 200))
  assert.deepEqual(emitted, ['What is the weather in Hyderabad?'])
})

test('startBridgeVoice transcribes wake mode segments, triggers onSpeechStart in command mode, and ignores deaf/tiny blobs', async () => {
  let vadHandlers = null
  const mockVad = async (h) => {
    vadHandlers = h
    return {
      stop: () => {},
      flush: () => {},
      setPushToTalk: () => {},
      setGuard: () => {},
      live: () => true,
      meter: () => ({ energy: 0, floor: 0.01, threshold: 0.025, speaking: false }),
    }
  }

  let currentMode = 'wake'
  const wakes = []
  const speechStarts = []
  const utterances = []
  const sttCalls = []
  let nextTranscript = 'Hey Jarvis, what time is it?'

  const mockFetch = async (url, init) => {
    sttCalls.push({ url, size: init.body.size, mode: currentMode })
    return {
      ok: true,
      status: 200,
      json: async () => ({ text: nextTranscript }),
    }
  }

  const v = await startBridgeVoice(
    {
      mode: () => currentMode,
      onWake: (trailing) => wakes.push(trailing),
      onSpeechStart: () => speechStarts.push(currentMode),
      onPartial: () => {},
      onUtterance: (text) => utterances.push(text),
      onError: (err) => assert.fail(`unexpected voice error: ${err}`),
    },
    {
      startVadImpl: mockVad,
      fetchImpl: mockFetch,
      bridgeUrl: 'http://127.0.0.1:8787',
      speakingNowImpl: () => '',
      speakingSinceImpl: () => 0,
      sttLangImpl: () => 'en-US',
    },
  )

  try {
    // 1. Tiny noise blob (<300B) should be dropped without calling /stt.
    vadHandlers.onEnd(new Blob([new Uint8Array(120)], { type: 'audio/webm' }), 50)
    await new Promise((r) => setTimeout(r, 20))
    assert.equal(sttCalls.length, 0)

    // 2. Wake mode MUST transcribe spoken blobs and fire onWake with trailing command.
    const speechBlob = new Blob([new Uint8Array(2048)], { type: 'audio/webm' })
    vadHandlers.onEnd(speechBlob, 900)
    await new Promise((r) => setTimeout(r, 30))
    assert.equal(sttCalls.length, 1)
    assert.deepEqual(wakes, ['what time is it?'])

    // 3. Command mode MUST fire onSpeechStart on VAD onset and emit utterance.
    currentMode = 'command'
    vadHandlers.onStart()
    assert.deepEqual(speechStarts, ['command'])

    nextTranscript = 'Open Safari.'
    vadHandlers.onEnd(speechBlob, 800)
    await new Promise((r) => setTimeout(r, 30))
    assert.deepEqual(utterances, ['Open Safari.'])

    // 4. Deaf mode MUST NOT call /stt.
    currentMode = 'deaf'
    const beforeDeaf = sttCalls.length
    vadHandlers.onEnd(new Blob([new Uint8Array(2048)], { type: 'audio/webm' }), 800)
    await new Promise((r) => setTimeout(r, 20))
    assert.equal(sttCalls.length, beforeDeaf)
    assert.equal(diag.engine, 'elevenlabs')
  } finally {
    v.stop()
  }
})

test('startBridgeVoice skips /stt when onEndCapture handles the segment (Wispr Flow mode)', async () => {
  let vadHandlers = null
  const sttCalls = []
  const v = await startBridgeVoice(
    {
      mode: () => 'command',
      onWake: () => {},
      onSpeechStart: () => {},
      onPartial: () => {},
      onEndCapture: () => true,
      onUtterance: () => {},
      onError: () => {},
    },
    {
      startVadImpl: async (h) => {
        vadHandlers = h
        return {
          stop: () => {},
          flush: () => {},
          setPushToTalk: () => {},
          setGuard: () => {},
          live: () => true,
          meter: () => ({ energy: 0, floor: 0.01, threshold: 0.025, speaking: false }),
        }
      },
      fetchImpl: async (url) => {
        sttCalls.push(url)
        return { ok: true, status: 200, json: async () => ({ text: 'ignored' }) }
      },
      bridgeUrl: 'http://127.0.0.1:8787',
      speakingNowImpl: () => '',
      speakingSinceImpl: () => 0,
      sttLangImpl: () => 'en-US',
    },
  )
  try {
    vadHandlers.onEnd(new Blob([new Uint8Array(2048)], { type: 'audio/webm' }), 800)
    await new Promise((r) => setTimeout(r, 20))
    assert.equal(sttCalls.length, 0)
  } finally {
    v.stop()
  }
})

test('live bridge /stt transcribes spoken audio end-to-end when bridge is running', async (t) => {
  try {
    const health = await fetch('http://127.0.0.1:8787/health')
    if (!health.ok) return t.skip('bridge not healthy')
  } catch {
    return t.skip('bridge not running on 127.0.0.1:8787')
  }

  const preflight = await fetch('http://127.0.0.1:8787/stt', {
    method: 'OPTIONS',
    headers: {
      origin: 'http://localhost:5173',
      'access-control-request-method': 'POST',
      'access-control-request-headers': 'content-type, x-stt-lang',
    },
  })
  assert.ok(preflight.ok)
  const allowHeaders = preflight.headers.get('access-control-allow-headers') ?? ''
  assert.match(allowHeaders, /x-stt-lang/i)

  const wisprRes = await fetch('http://127.0.0.1:8787/wispr/status')
  assert.equal(wisprRes.status, 200)
  const wisprJson = await wisprRes.json()
  assert.equal(typeof wisprJson.trusted, 'boolean')
  assert.equal(typeof wisprJson.wisprRunning, 'boolean')

  const wavPath = join(tmpdir(), `jarvis-voice-test-${Date.now()}.wav`)
  const webmPath = join(tmpdir(), `jarvis-voice-test-${Date.now()}.webm`)
  try {
    await execFileAsync('say', ['-o', wavPath, '--data-format=LEI16@16000', 'Hey Jarvis, what time is it'])
    await execFileAsync('ffmpeg', ['-y', '-loglevel', 'error', '-i', wavPath, '-c:a', 'libopus', webmPath])
    const buf = await readFile(webmPath)

    const t0 = performance.now()
    const res = await fetch('http://127.0.0.1:8787/stt', {
      method: 'POST',
      headers: { 'content-type': 'audio/webm', 'x-stt-lang': 'en' },
      body: buf,
    })
    const ms = performance.now() - t0
    assert.equal(res.status, 200)
    const data = await res.json()
    assert.match(data.text, /jarvis/i)
    assert.ok(ms < 5000, `expected /stt <5000ms, got ${Math.round(ms)}ms`)
  } finally {
    await unlink(wavPath).catch(() => {})
    await unlink(webmPath).catch(() => {})
  }
})

test('selectPreferredMic picks the built-in mic over Bluetooth buds, iPhone and virtual devices', () => {
  const id = audio.selectPreferredMic([
    { deviceId: 'default', label: 'Default - OnePlus Nord Buds 3 Pro (Bluetooth)' },
    { deviceId: 'buds', label: 'OnePlus Nord Buds 3 Pro (Bluetooth)' },
    { deviceId: 'bh', label: 'BlackHole 2ch (Virtual)' },
    { deviceId: 'mb-mic', label: 'MacBook Air Microphone (Built-in)' },
    { deviceId: 'phone', label: 'Kushwanth’s iPhone Microphone' },
  ])
  assert.equal(id, 'mb-mic')
  assert.equal(audio.selectPreferredMic([{ deviceId: 'buds', label: 'Buds (Bluetooth)' }]), undefined)
})
