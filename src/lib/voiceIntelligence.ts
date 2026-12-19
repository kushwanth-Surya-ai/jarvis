/**
 * Voice Intelligence Layer.
 *
 * Refines raw speech-to-text transcripts before human approval:
 * - Resolves mid-utterance self-corrections ("no wait", "actually", "I mean")
 * - Fixes common STT spelling, contraction, and tech-term mistakes
 * - Cleans grammar, vocal fillers, and repeated-word stutters
 * - Formats proper capitalization and terminal punctuation (? vs .)
 */

const FILLERS = /\b(um+|uh+|er+|ah+|you know)\b/gi
const SELF_CORRECTION =
  /^.*?\b(?:no wait|wait no|actually|i mean|scratch that|sorry)\b[,.\s]*/i
const QUESTION_LEAD =
  /^(what|where|when|who|whom|whose|which|why|how|is|are|was|were|can|could|would|will|shall|do|does|did|have|has|had)\b/i

const FRAGMENT_REWRITES: Array<[RegExp, string]> = [
  [/^(?:the\s+)?(?:owner|ceo|founder)\s+(?:of|for)\s+(.+)$/i, 'Who is the owner of $1?'],
  [/^(?:the\s+)?(?:price|cost|pricing)\s+(?:of|for)\s+(.+)$/i, 'What is the price of $1?'],
  [/^(?:the\s+)?(?:rating|score|review)\s+(?:of|for)\s+(.+)$/i, 'What is the rating of $1?'],
  [/^(?:the\s+)?(?:release(?:\s+date)?|launch(?:\s+date)?)\s+(?:of|for)\s+(.+)$/i, 'When is the release date of $1?'],
  [/^(?:the\s+)?weather\s+(?:in|of|at|for)\s+(.+)$/i, 'What is the weather in $1?'],
  [/^(?:the\s+)?(?:meaning|definition)\s+(?:of|for)\s+(.+)$/i, 'What is the meaning of $1?'],
  [/^tell\s+me\s+(?:about\s+)?(.+)$/i, 'Tell me about $1.'],
]

const SPELL_AND_GRAMMAR: Array<[RegExp, string]> = [
  // Contractions & pronouns
  [/\bim\b/gi, "I'm"],
  [/\bive\b/gi, "I've"],
  [/\bill\s+(make|do|check|send|open|create|build|tell|show|try)\b/gi, "I'll $1"],
  [/\bdont\b/gi, "don't"],
  [/\bcant\b/gi, "can't"],
  [/\bwont\b/gi, "won't"],
  [/\bdidnt\b/gi, "didn't"],
  [/\bdoesnt\b/gi, "doesn't"],
  [/\bisnt\b/gi, "isn't"],
  [/\barent\b/gi, "aren't"],
  [/\byoure\b/gi, "you're"],
  [/\bthats\b/gi, "that's"],
  [/\bwhats\b/gi, "what's"],
  [/\blets\s+(make|do|go|build|create|try|check|open)\b/gi, "let's $1"],

  // Common STT misspellings & tech terms
  [/\bteh\b/gi, 'the'],
  [/\brecieve\b/gi, 'receive'],
  [/\bseperate\b/gi, 'separate'],
  [/\boccured\b/gi, 'occurred'],
  [/\buntill\b/gi, 'until'],
  [/\bdefinately\b/gi, 'definitely'],
  [/\bbecuase\b/gi, 'because'],
  [/\benviroment\b/gi, 'environment'],
  [/\becomerce\b/gi, 'e-commerce'],
  [/\bwhats\s*app\b/gi, 'WhatsApp'],
  [/\banti[- ]?gravity\b/gi, 'Antigravity'],
  [/\be[- ]?commerce\b/gi, 'e-commerce'],
  [/\bget hub\b/gi, 'GitHub'],
  [/\bchat\s*g?\s*p?\s*t\b/gi, 'ChatGPT'],
  [/\bopen\s+a\.?\s*i\.?\b/gi, 'OpenAI'],
  [/\bspace\s*x\b/gi, 'SpaceX'],
  [/\byou\s*tube\b/gi, 'YouTube'],
  [/\b(?:eleven|11)\s*labs\b/gi, 'ElevenLabs'],
  [/\bi\.?\s*m\.?\s*d\.?\s*b\.?\b/gi, 'IMDb'],
  [/\b(?:alan|ellen|alon|elon)\s+(?:mosque|musk|mask|mosk)(?:\s+[a-z0-9]*mos[a-z0-9]*)?\b/gi, 'Elon Musk'],
  [/\bv\.?\s*s\.?\s*code\b/gi, 'VS Code'],
  [/\bjava\s+script\b/gi, 'JavaScript'],
  [/\btype\s+script\b/gi, 'TypeScript'],
  [/\bpie\s+thon\b/gi, 'Python'],

  // Grammar cleanup
  [/\bcan you able to\b/gi, 'can you'],
  [/\btell me what is the\b/gi, 'tell me what the'],
]

export function refineVoiceText(raw: string): string {
  let s = raw.trim()
  if (!s) return ''

  // Keep only the corrected clause if the user backtracked mid-sentence
  if (SELF_CORRECTION.test(s)) {
    const corrected = s.replace(SELF_CORRECTION, '').trim()
    if (corrected.split(/\s+/).length >= 2) s = corrected
  }

  for (const [pattern, replacement] of SPELL_AND_GRAMMAR) {
    s = s.replace(pattern, replacement)
  }

  s = s
    .replace(FILLERS, ' ')
    .replace(/\b(\w+)\s+\1\b/gi, '$1')
    .replace(/[.!?]+\s+(?=[a-z])/g, ' ')
    .replace(/[.!?]+\s+(of|in|on|at|to|for|with|from|about|and|or|but|the|a|an)\b/gi, ' $1')
    .replace(/\s+([,.;!?])/g, '$1')
    .replace(/\s+/g, ' ')
    .replace(/^[\s,.;:-]+/, '')
    .trim()

  if (!s) return ''

  // Structure common noun-phrase fragments into proper sentences
  const bare = s.replace(/[.!?]+$/, '').trim()
  for (const [pattern, template] of FRAGMENT_REWRITES) {
    if (pattern.test(bare)) {
      s = bare.replace(pattern, template)
      break
    }
  }

  s = s.replace(/\bi\b/g, 'I')
  s = s.charAt(0).toUpperCase() + s.slice(1)

  if (!/[.!?]$/.test(s)) {
    s += QUESTION_LEAD.test(s) ? '?' : '.'
  }

  return s
}
