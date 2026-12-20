/**
 * Antigravity (`agy`) adapter for the JARVIS bridge.
 *
 * Keeps ONE persistent `agy --input-format stream-json --output-format stream-json`
 * process warm per WebSocket connection so turns skip the ~15-20s CLI startup
 * overhead and stream back in ~2-3s using `Gemini Hydrogen (Low)` by default.
 */

import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'

const DEFAULT_AGY_MODEL = 'Gemini Hydrogen (Low)'

/**
 * Creates a persistent streaming session backed by the `agy` CLI.
 *
 * @param {object} opts
 * @param {AsyncIterable<object>} opts.prompt Async generator yielding `{ message: { content } }` turns.
 * @param {string} opts.cwd Working directory for file/shell tools.
 * @param {string} [opts.model] Optional Antigravity model name (from `JARVIS_MODEL`).
 * @param {boolean} opts.allowWrites Whether write/shell tools are auto-approved.
 * @param {string} opts.systemPrompt System instructions prepended on the first turn.
 */
export function createAntigravitySession({
  prompt,
  cwd,
  model,
  allowWrites,
  systemPrompt,
}) {
  const agyBin = process.env.JARVIS_AGY_EXECUTABLE || 'agy'
  const chosenModel =
    model && !model.startsWith('claude-') ? model : DEFAULT_AGY_MODEL

  let conversationId = null
  let hasCompletedTurn = false
  let child = null
  let closed = false
  let firstTurn = true
  let warmingUp = false

  const eventQueue = []
  let wakeConsumer = null

  const pushEvent = (item) => {
    eventQueue.push(item)
    if (wakeConsumer) {
      const wake = wakeConsumer
      wakeConsumer = null
      wake()
    }
  }

  let turnDoneResolve = null
  let resetTurnTimer = null
  const waitForTurnResult = () =>
    new Promise((resolve) => {
      turnDoneResolve = resolve
    })

  function startProcess(resumeId = null) {
    const args = [
      '--input-format',
      'stream-json',
      '--output-format',
      'stream-json',
      '--disable-slash-commands',
      '--model',
      chosenModel,
      '-p=',
    ]

    if (resumeId) {
      args.push('--conversation', resumeId)
    }

    if (allowWrites) {
      args.push('--mode', 'auto', '--dangerously-skip-permissions')
    } else {
      args.push('--sandbox')
    }

    const proc = spawn(agyBin, args, {
      cwd,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: process.env,
    })

    let stderrBuf = ''
    let authErrorHandled = false
    proc.stderr.on('data', (chunk) => {
      const text = chunk.toString()
      stderrBuf += text
      if (
        !authErrorHandled &&
        (stderrBuf.includes('Authentication required.') ||
          stderrBuf.includes('You are not logged into Antigravity'))
      ) {
        authErrorHandled = true
        if (turnDoneResolve) {
          pushEvent({
            type: 'result',
            subtype: 'error_during_execution',
            errors: [
              'Antigravity CLI is not logged in. Run `agy login` in your terminal, or log in with `claude /login` and restart without `--antigravity`.',
            ],
          })
          turnDoneResolve()
          turnDoneResolve = null
        }
        if (child === proc) child = null
        try {
          proc.kill('SIGTERM')
        } catch {
          /* ignore */
        }
      }
    })

    const rl = createInterface({ input: proc.stdout, crlfDelay: Infinity })
    rl.on('line', (line) => {
      if (child !== proc) return
      const trimmed = line.trim()
      if (!trimmed.startsWith('{')) return
      let ev
      try {
        ev = JSON.parse(trimmed)
      } catch {
        return
      }

      if (ev.event === 'init') {
        if (ev.conversation_id) conversationId = ev.conversation_id
        resetTurnTimer?.()
        return
      }

      if (ev.event === 'step_update' && ev.step_update) {
        resetTurnTimer?.()
        if (warmingUp) return
        const su = ev.step_update
        if (
          su.step_type === 'agent_response' &&
          typeof su.text_delta === 'string' &&
          su.text_delta.length > 0
        ) {
          pushEvent({
            type: 'stream_event',
            event: {
              type: 'content_block_delta',
              delta: { type: 'text_delta', text: su.text_delta },
            },
          })
        } else if (
          su.step_type === 'tool' &&
          su.state === 'ACTIVE' &&
          su.tool_name
        ) {
          pushEvent({
            type: 'stream_event',
            event: {
              type: 'content_block_start',
              content_block: {
                type: 'tool_use',
                id: String(su.step_index ?? Date.now()),
                name: su.tool_name,
              },
            },
          })
        }
        return
      }

      if (ev.event === 'result' && ev.result) {
        const r = ev.result
        if (r.conversation_id && !conversationId) {
          conversationId = r.conversation_id
        }
        if (warmingUp) {
          warmingUp = false
          if (r.status === 'SUCCESS') hasCompletedTurn = true
          turnDoneResolve?.()
          turnDoneResolve = null
          return
        }
        if (r.status === 'SUCCESS') {
          hasCompletedTurn = true
          pushEvent({
            type: 'result',
            subtype: 'success',
            result: r.response ?? '',
            total_cost_usd: null,
          })
        } else {
          pushEvent({
            type: 'result',
            subtype: 'error_during_execution',
            errors: [r.error || 'Antigravity turn failed'],
          })
        }
        turnDoneResolve?.()
        turnDoneResolve = null
      }
    })

    proc.on('error', (err) => {
      if (child !== proc) return
      child = null
      if (turnDoneResolve) {
        pushEvent({
          type: 'result',
          subtype: 'error_during_execution',
          errors: [err.message],
        })
        turnDoneResolve()
        turnDoneResolve = null
      }
    })

    proc.on('close', (code) => {
      if (child !== proc) return
      child = null
      if (turnDoneResolve) {
        pushEvent({
          type: 'result',
          subtype: 'error_during_execution',
          errors: [
            stderrBuf.trim() || `agy exited with code ${code ?? 'unknown'}`,
          ],
        })
        turnDoneResolve()
        turnDoneResolve = null
      }
    })

    child = proc
    return proc
  }

  // Spawn `agy` immediately on WebSocket connect so Node + MCP servers are
  // already booted and waiting on stdin when the user's first command arrives.
  // Do NOT block the pump loop behind a dummy warmup LLM turn, because a slow
  // or stalled warmup turn would wedge the user's real question behind it.
  startProcess()

  // Pump incoming user turns into the warm `agy` process stdin.
  ;(async () => {
    try {
      for await (const msg of prompt) {
        if (closed) break
        const text = msg?.message?.content
        if (typeof text !== 'string' || !text.trim()) continue

        if (!child || child.killed) {
          startProcess(hasCompletedTurn ? conversationId : null)
        }

        const turnText = firstTurn
          ? `${systemPrompt}\n\nUser: ${text}`
          : text
        firstTurn = false

        const turnDone = waitForTurnResult()
        child.stdin.write(
          JSON.stringify({ event: 'user', message: { content: turnText } }) +
            '\n',
        )
        let timedOut = false
        let timer = null
        const armTimer = () => {
          if (timer) clearTimeout(timer)
          timer = setTimeout(() => {
            timedOut = true
            if (turnDoneResolve) {
              pushEvent({
                type: 'result',
                subtype: 'error_during_execution',
                errors: ['Antigravity response timed out after 120s of inactivity'],
              })
              const old = child
              child = null
              try {
                old?.kill('SIGTERM')
              } catch {
                /* ignore */
              }
              turnDoneResolve()
              turnDoneResolve = null
            }
          }, 120_000)
        }
        resetTurnTimer = armTimer
        armTimer()
        await turnDone
        resetTurnTimer = null
        if (timer) clearTimeout(timer)
        if (timedOut) firstTurn = true
      }
    } finally {
      pushEvent(null)
    }
  })()

  return {
    async *[Symbol.asyncIterator]() {
      while (true) {
        while (eventQueue.length > 0) {
          const item = eventQueue.shift()
          if (item === null) return
          yield item
        }
        if (closed) return
        await new Promise((resolve) => {
          wakeConsumer = resolve
        })
      }
    },
    interrupt() {
      warmingUp = false
      if (child) {
        const old = child
        child = null
        try {
          old.kill('SIGTERM')
        } catch {
          /* already exited */
        }
      }
      if (turnDoneResolve) {
        pushEvent({
          type: 'result',
          subtype: 'error_during_execution',
          errors: ['interrupted'],
        })
        turnDoneResolve()
        turnDoneResolve = null
      }
      if (!hasCompletedTurn) firstTurn = true
      if (!closed) {
        startProcess(hasCompletedTurn ? conversationId : null)
      }
    },
    close() {
      closed = true
      if (child) {
        try {
          child.stdin.end()
          child.kill('SIGTERM')
        } catch {
          /* already exited */
        }
        child = null
      }
      turnDoneResolve?.()
      turnDoneResolve = null
      pushEvent(null)
    },
  }
}
