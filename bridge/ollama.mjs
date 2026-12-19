/**
 * Local Ollama adapter (`llama3.2:3b` at http://localhost:11434) for fast
 * Tier 1 grounded answer phrasing on MacBook Air M1 8GB.
 */

const OLLAMA_URL = process.env.JARVIS_OLLAMA_URL || 'http://127.0.0.1:11434'
const OLLAMA_MODEL = process.env.JARVIS_OLLAMA_MODEL || 'llama3.2:3b'

let cachedReady = null
let cachedAt = 0

export async function isOllamaReady() {
  if (cachedReady !== null && Date.now() - cachedAt < 15_000) {
    return cachedReady
  }
  try {
    const res = await fetch(`${OLLAMA_URL}/api/tags`, {
      signal: AbortSignal.timeout(400),
    })
    if (!res.ok) {
      cachedReady = false
      cachedAt = Date.now()
      return false
    }
    const data = await res.json()
    const models = (data?.models ?? []).map((m) => String(m?.name ?? ''))
    cachedReady = models.some((m) => m.startsWith(OLLAMA_MODEL.split(':')[0]))
    cachedAt = Date.now()
    return cachedReady
  } catch {
    cachedReady = false
    cachedAt = Date.now()
    return false
  }
}

export async function streamOllamaGrounded(prompt, onDelta, signal) {
  const res = await fetch(`${OLLAMA_URL}/api/generate`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      model: OLLAMA_MODEL,
      prompt,
      system:
        'You are JARVIS. Answer in 1 to 2 short spoken sentences using ONLY the provided verified facts. Plain text only, no markdown.',
      stream: true,
      keep_alive: '30m',
      options: { num_ctx: 4096, temperature: 0.4 },
    }),
    signal,
  })
  if (!res.ok || !res.body) {
    throw new Error(`Ollama returned ${res.status}`)
  }

  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let full = ''
  let buf = ''

  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    buf += decoder.decode(value, { stream: true })
    const lines = buf.split('\n')
    buf = lines.pop() ?? ''
    for (const line of lines) {
      if (!line.trim()) continue
      try {
        const obj = JSON.parse(line)
        if (obj.response) {
          full += obj.response
          onDelta(obj.response)
        }
      } catch {
        /* ignore partial json */
      }
    }
  }
  return full.trim()
}
