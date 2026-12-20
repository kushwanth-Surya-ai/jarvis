/**
 * 3-Tier Brain Router, Session Memory, and Pre-warmer (§3, §4, §7).
 *
 * Tier 0 (<=50ms): greetings, time, date, simple math, session recap.
 * Tier 1 (<=1.5s): entity fact questions via Google Bridge.
 * Tier 2 (streaming): deep reasoning / coding / browser tasks via LLM.
 */

export function routeTier0(rawQuery, sessionCtx = { turns: [], activeEntity: null }) {
  const q = String(rawQuery ?? '').trim().replace(/[?.!]+$/, '')
  if (!q) return null

  // Greetings
  if (/^(?:hey|hi|hello|good\s+(?:morning|afternoon|evening))(?:\s+jarvis)?$/i.test(q)) {
    return { tier: 0, answer: 'At your service, sir. How can I help?' }
  }

  // Current time
  if (/^(?:what\s+time\s+is\s+it(?:\s+(?:right\s+)?now)?|what(?:'s|\s+is)\s+(?:the\s+)?(?:current\s+)?time(?:\s+(?:right\s+)?now)?|tell\s+me\s+the\s+time|current\s+time|time\s+now)$/i.test(q)) {
    const now = new Date()
    const timeStr = now.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
    return { tier: 0, answer: `It is ${timeStr}, sir.` }
  }

  // Current date / day
  if (/^(?:what(?:'s|\s+is)\s+(?:today'?s\s+)?(?:the\s+)?date|what\s+day\s+is\s+it|today'?s\s+date)$/i.test(q)) {
    const now = new Date()
    const dateStr = now.toLocaleDateString('en-US', {
      weekday: 'long',
      month: 'long',
      day: 'numeric',
      year: 'numeric',
    })
    return { tier: 0, answer: `Today is ${dateStr}, sir.` }
  }

  // Simple arithmetic: "what is 25 * 4" or "calculate 120 + 30"
  const mathM = q.match(
    /^(?:what\s+is\s+|calculate\s+)?(-?\d+(?:\.\d+)?)\s*([+\-*/x×÷]|plus|minus|times|divided\s+by)\s*(-?\d+(?:\.\d+)?)$/i,
  )
  if (mathM) {
    const a = Number(mathM[1])
    const op = mathM[2].toLowerCase()
    const b = Number(mathM[3])
    let res = null
    if (op === '+' || op === 'plus') res = a + b
    else if (op === '-' || op === 'minus') res = a - b
    else if (op === '*' || op === 'x' || op === 'times') res = a * b
    else if ((op === '/' || op === '÷' || op === 'divided by') && b !== 0) res = a / b
    if (res !== null && Number.isFinite(res)) {
      const formatted = Number.isInteger(res) ? String(res) : res.toFixed(2).replace(/\.?0+$/, '')
      return { tier: 0, answer: `That is ${formatted}, sir.` }
    }
  }

  // Session recap
  if (/^(?:what\s+did\s+we\s+(?:discuss|talk\s+about)|recap|summarize\s+(?:our\s+)?(?:chat|session))$/i.test(q)) {
    const recent = (sessionCtx.turns ?? []).slice(-6)
    if (!recent.length) {
      return { tier: 0, answer: 'We have just started, sir — no earlier topics yet.' }
    }
    const topics = recent
      .filter((t) => t.role === 'user')
      .map((t) => t.text)
      .slice(-3)
      .join('; ')
    return { tier: 0, answer: `So far you asked about: ${topics}.` }
  }

  return null
}

/**
 * Resolve pronouns ("it", "its", "he", "his", "she", "her", "him", "that")
 * against sessionCtx.activeEntity for seamless follow-up questions.
 */
export function resolvePronouns(query, activeEntity) {
  if (!activeEntity?.name) return query
  const q = String(query ?? '').trim()
  if (!/\b(?:it|its|he|his|she|her|him|that)\b/i.test(q)) return q

  const name = activeEntity.name
  return q
    .replace(/\b(?:its|his|her)\b/gi, `${name}'s`)
    .replace(/\b(?:it|he|she|him|that)\b/gi, name)
}

/**
 * Template-based instant follow-up chips per cardType (§4).
 */
export function generateFollowUpChips(card) {
  const title = card?.title
  if (!title) return []
  const hl = card?.highlight?.label?.toUpperCase() || ''

  if (card.cardType === 'company') {
    return [
      hl !== 'FOUNDERS' ? `Who founded ${title}?` : null,
      hl !== 'CEO' ? `Who is the CEO of ${title}?` : null,
      hl !== 'FOUNDED' ? `When was ${title} founded?` : null,
      `Where is ${title} headquartered?`,
    ]
      .filter(Boolean)
      .slice(0, 3)
  }

  if (card.cardType === 'person') {
    return [
      `When was ${title} born?`,
      `What is ${title} known for?`,
      `Latest news about ${title}`,
    ].slice(0, 3)
  }

  if (card.cardType === 'place') {
    return [
      hl !== 'CAPITAL' ? `What is the capital of ${title}?` : null,
      `Tell me more about ${title}`,
    ]
      .filter(Boolean)
      .slice(0, 3)
  }

  return [`Tell me more about ${title}`]
}

const TOP_ENTITIES = [
  'Who is the founder of Apple?',
  'Who is the founder of Nvidia company?',
  'Who is Mahesh Babu?',
  'Who is Prabhas?',
  'Who is Elon Musk?',
  'Who is the Prime Minister of India?',
]

export function prewarmTopEntities(lookupFn) {
  setTimeout(() => {
    void (async () => {
      for (const q of TOP_ENTITIES) {
        try {
          await lookupFn(q)
        } catch {
          /* ignore prewarm failures */
        }
      }
    })()
  }, 1500)
}
