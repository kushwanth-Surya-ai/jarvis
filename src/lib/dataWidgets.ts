import { BRIDGE_HTTP_URL } from '../config'

export type DataMetric = {
  label: string
  value: string
  unit?: string
}

export type GalleryItem = {
  id: string
  title: string
  url: string
  fullUrl?: string
  source: string
  sourceUrl?: string
  date?: string
  tags?: string[]
}

export type GalleryState = {
  query: string
  source: 'personal' | 'web'
  activeFilter: string
  selectedIndex: number | null
  slideshow: boolean
  items: GalleryItem[]
}

export type ContactCardData = {
  id: string
  fullName: string
  nickname?: string
  relationship?: string
  organization?: string
  jobTitle?: string
  photoUrl?: string
  primaryPhone?: string
  phones: Array<{ label: string; value: string; masked: string }>
  emails: Array<{ label: string; value: string }>
  birthday?: string
  birthdayDaysUntil?: number
  addresses: Array<{ label: string; formatted: string; mapsUrl: string }>
  note?: string
  hasNote?: boolean
  maskNumbers?: boolean
  actions: {
    callUrl?: string
    facetimeUrl?: string
    messageUrl?: string
    whatsappUrl?: string
    emailUrl?: string
    contactsUrl?: string
  }
}

export type BridgeCard = {
  requestId: string
  cardType: 'entity_fact' | 'person' | 'company' | 'place' | 'concept' | 'none'
  visualType: 'entity' | 'diagram' | 'gallery' | 'contact' | 'contact_list' | 'none'
  title: string
  subtitle?: string
  image?: { url: string; alt: string; credit?: string; entityId?: string; score: number } | null
  diagramSteps?: string[]
  gallery?: GalleryState
  contact?: ContactCardData
  contactsList?: ContactCardData[]
  facts: Array<{ label: string; value: string }>
  highlight?: { label: string; value: string }
  summary?: string
  sources: Array<{ name: string; url: string }>
  confidence: number
  followUps?: string[]
  clarifications?: Array<{ label: string; query: string }>
}

export type DataWidgetData = {
  id: string
  requestId?: string
  visualType: 'entity' | 'diagram' | 'clock' | 'stat' | 'gallery' | 'contact' | 'contact_list' | 'none'
  revealed?: boolean
  subject: string
  subtitle?: string
  imageUrl?: string
  logoUrl?: string
  monogram: string
  diagramSteps?: string[]
  gallery?: GalleryState
  contact?: ContactCardData
  contactsList?: ContactCardData[]
  highlight?: { label: string; value: string }
  metrics: DataMetric[]
  summary?: string
  sources?: Array<{ name: string; url: string }>
  followUps?: string[]
  clarifications?: Array<{ label: string; query: string }>
}

export function fromBridgeCard(card: BridgeCard): DataWidgetData {
  const rawImg =
    card.visualType === 'entity' && card.image && card.image.score >= 0.7
      ? card.image.url
      : undefined
  const imageUrl = rawImg
    ? rawImg.startsWith('/')
      ? `${BRIDGE_HTTP_URL}${rawImg}`
      : rawImg
    : undefined
  return {
    id: `card-${card.requestId}`,
    requestId: card.requestId,
    visualType:
      card.visualType === 'contact' && card.contact
        ? 'contact'
        : card.visualType === 'contact_list' && card.contactsList
          ? 'contact_list'
          : card.visualType === 'gallery' && card.gallery
            ? 'gallery'
            : imageUrl
              ? 'entity'
              : card.visualType === 'diagram'
                ? 'diagram'
                : 'none',
    revealed: false,
    subject: card.title,
    subtitle: card.subtitle,
    imageUrl,
    monogram: card.title.slice(0, 2).toUpperCase(),
    diagramSteps: card.diagramSteps,
    contact: card.contact,
    contactsList: card.contactsList,
    gallery: card.gallery
      ? {
          ...card.gallery,
          items: card.gallery.items.map((it) => ({
            ...it,
            url: it.url.startsWith('/') ? `${BRIDGE_HTTP_URL}${it.url}` : it.url,
          })),
        }
      : undefined,
    highlight: card.highlight,
    metrics: card.facts.slice(0, 4).map((f) => ({ label: f.label, value: f.value })),
    summary: card.summary,
    sources: card.sources,
    followUps: card.followUps,
    clarifications: card.clarifications,
  }
}

const BRAND_DOMAINS: Array<[RegExp, string, string]> = [
  [/\b(?:eleven\s*labs|11\s*labs)\b/i, 'ElevenLabs', 'elevenlabs.io'],
  [/\bantigravity\b/i, 'Antigravity', 'antigravity.google'],
  [/\b(?:google\s*ai|gemini)\b/i, 'Google AI', 'gemini.google.com'],
  [/\bgoogle\b/i, 'Google', 'google.com'],
  [/\b(?:openai|chatgpt|gpt-?4|gpt-?5)\b/i, 'OpenAI', 'openai.com'],
  [/\b(?:anthropic|claude)\b/i, 'Claude', 'claude.ai'],
  [/\bgithub\b/i, 'GitHub', 'github.com'],
  [/\bvercel\b/i, 'Vercel', 'vercel.com'],
  [/\bsupabase\b/i, 'Supabase', 'supabase.com'],
  [/\bstripe\b/i, 'Stripe', 'stripe.com'],
  [/\bcloudflare\b/i, 'Cloudflare', 'cloudflare.com'],
  [/\b(?:aws|amazon\s+web\s+services)\b/i, 'AWS', 'aws.amazon.com'],
  [/\bamazon\b/i, 'Amazon', 'amazon.com'],
  [/\bnetflix\b/i, 'Netflix', 'netflix.com'],
  [/\bspotify\b/i, 'Spotify', 'spotify.com'],
  [/\bapple|icloud\b/i, 'Apple', 'apple.com'],
  [/\bmicrosoft|azure|copilot\b/i, 'Microsoft', 'microsoft.com'],
  [/\bfigma\b/i, 'Figma', 'figma.com'],
  [/\bnotion\b/i, 'Notion', 'notion.so'],
  [/\blinear\b/i, 'Linear', 'linear.app'],
  [/\byoutube\b/i, 'YouTube', 'youtube.com'],
  [/\bimdb\b/i, 'IMDb', 'imdb.com'],
  [/\bmarvel\b/i, 'Marvel', 'marvel.com'],
  [/\bwhatsapp\b/i, 'WhatsApp', 'whatsapp.com'],
  [/\bslack\b/i, 'Slack', 'slack.com'],
  [/\bdiscord\b/i, 'Discord', 'discord.com'],
  [/\bdocker\b/i, 'Docker', 'docker.com'],
  [/\bnvidia\b/i, 'NVIDIA', 'nvidia.com'],
  [/\bcursor\b/i, 'Cursor', 'cursor.com'],
  [/\bperplexity\b/i, 'Perplexity', 'perplexity.ai'],
  [/\bmidjourney\b/i, 'Midjourney', 'midjourney.com'],
  [/\btailwind\b/i, 'Tailwind', 'tailwindcss.com'],
  [/\breact\b/i, 'React', 'react.dev'],
  [/\bpython\b/i, 'Python', 'python.org'],
]

const ONES: Record<string, number> = {
  zero: 0,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  thirteen: 13,
  fourteen: 14,
  fifteen: 15,
  sixteen: 16,
  seventeen: 17,
  eighteen: 18,
  nineteen: 19,
}

const TENS: Record<string, number> = {
  twenty: 20,
  thirty: 30,
  forty: 40,
  fifty: 50,
  sixty: 60,
  seventy: 70,
  eighty: 80,
  ninety: 90,
}

const SCALES: Record<string, number> = {
  hundred: 100,
  thousand: 1_000,
  million: 1_000_000,
  billion: 1_000_000_000,
  lakh: 100_000,
  crore: 10_000_000,
}

const NUM_WORD =
  '(?:zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|million|billion|lakh|crore)'

function parseSpokenNumber(phrase: string): number | null {
  const tokens = phrase
    .toLowerCase()
    .replace(/[-,]/g, ' ')
    .split(/\s+/)
    .filter((t) => t && t !== 'and')
  if (!tokens.length) return null

  const ptIdx = tokens.indexOf('point')
  if (ptIdx > 0 && ptIdx < tokens.length - 1) {
    const whole = parseSpokenNumber(tokens.slice(0, ptIdx).join(' '))
    const fracDigits = tokens
      .slice(ptIdx + 1)
      .map((t) => ONES[t])
      .filter((n) => n !== undefined && n < 10)
    if (whole !== null && fracDigits.length) {
      return Number(`${whole}.${fracDigits.join('')}`)
    }
  }

  let total = 0
  let current = 0
  let matched = false
  for (const tok of tokens) {
    if (tok in ONES) {
      current += ONES[tok]
      matched = true
    } else if (tok in TENS) {
      current += TENS[tok]
      matched = true
    } else if (tok === 'hundred') {
      current = (current || 1) * 100
      matched = true
    } else if (tok in SCALES) {
      current = (current || 1) * SCALES[tok]
      total += current
      current = 0
      matched = true
    } else {
      return null
    }
  }
  return matched ? total + current : null
}

function detectPeriod(after: string): string {
  const m = after.match(
    /^\s*(?:\/\s*|per\s+|a\s+)(month|mo|year|yr|week|wk|day|hour|hr|user|seat)\b/i,
  )
  if (!m) return ''
  const u = m[1].toLowerCase()
  if (u === 'month') return '/mo'
  if (u === 'year') return '/yr'
  if (u === 'week') return '/wk'
  if (u === 'hour') return '/hr'
  return `/${u}`
}

const ORDINALS: Record<string, number> = {
  first: 1,
  second: 2,
  third: 3,
  fourth: 4,
  fifth: 5,
  sixth: 6,
  seventh: 7,
  eighth: 8,
  ninth: 9,
  tenth: 10,
  eleventh: 11,
  twelfth: 12,
  thirteenth: 13,
  fourteenth: 14,
  fifteenth: 15,
  sixteenth: 16,
  seventeenth: 17,
  eighteenth: 18,
  nineteenth: 19,
  twentieth: 20,
  'twenty-first': 21,
  'twenty-second': 22,
  'twenty-third': 23,
  'twenty-fourth': 24,
  'twenty-fifth': 25,
  'twenty-sixth': 26,
  'twenty-seventh': 27,
  'twenty-eighth': 28,
  'twenty-ninth': 29,
  thirtieth: 30,
  'thirty-first': 31,
}

const MONTHS: Record<string, string> = {
  january: 'Jan',
  jan: 'Jan',
  february: 'Feb',
  feb: 'Feb',
  march: 'Mar',
  mar: 'Mar',
  april: 'Apr',
  apr: 'Apr',
  may: 'May',
  june: 'Jun',
  jun: 'Jun',
  july: 'Jul',
  jul: 'Jul',
  august: 'Aug',
  aug: 'Aug',
  september: 'Sep',
  sep: 'Sep',
  sept: 'Sep',
  october: 'Oct',
  oct: 'Oct',
  november: 'Nov',
  nov: 'Nov',
  december: 'Dec',
  dec: 'Dec',
}

function parseSpokenYear(raw?: string): string {
  if (!raw) return ''
  const s = raw.trim().toLowerCase()
  if (/^\d{4}$/.test(s)) return s
  // "twenty twenty-seven" -> 2027
  const m = s.match(/^(twenty|nineteen)\s+(?:(twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)(?:[-\s]+(\w+))?|(\w+))$/)
  if (m) {
    const century = m[1] === 'twenty' ? 2000 : 1900
    const tens = m[2] ? (TENS[m[2]] ?? 0) : 0
    const ones = m[3] ? (ONES[m[3]] ?? 0) : m[4] ? (ONES[m[4]] ?? TENS[m[4]] ?? 0) : 0
    const yr = century + tens + ones
    if (yr >= 1900 && yr <= 2100) return String(yr)
  }
  return ''
}

function extractDates(raw: string): DataMetric[] {
  const results: DataMetric[] = []
  const monthNames = Object.keys(MONTHS).join('|')
  const ordNames = Object.keys(ORDINALS).join('|')
  const yrPart = '(?:,?\\s+(?:in\\s+)?(\\d{4}|(?:twenty|nineteen)\\s+[a-z-]+(?:\\s+[a-z-]+)?))?'

  // "eighteenth of June, twenty twenty-seven" or "18th of June 2027"
  const spokenDateRe = new RegExp(
    `\\b(?:the\\s+)?(${ordNames}|\\d{1,2}(?:st|nd|rd|th)?)\\s+of\\s+(${monthNames})${yrPart}`,
    'gi',
  )
  let m: RegExpExecArray | null
  while ((m = spokenDateRe.exec(raw)) !== null) {
    const dayRaw = m[1].toLowerCase()
    const day = ORDINALS[dayRaw] ?? parseInt(dayRaw, 10)
    const mon = MONTHS[m[2].toLowerCase()]
    const yr = parseSpokenYear(m[3])
    if (!day || !mon) continue
    const before = raw.slice(Math.max(0, m.index - 80), m.index)
    const titleMatch = before.match(/(?:is|directly,?|follows?|releases?|arrives?|launches?)\s+([A-Z][^.!?,]{2,42}?)\s+(?:on|in|arriving|releasing)?\s*$/i)
    const rawLabel = titleMatch ? titleMatch[1].replace(/\s+(?:on|is|follows)$/i, '').trim() : ''
    const label =
      rawLabel && !/^(?:scheduled|set|slated|expected|planned)\b/i.test(rawLabel)
        ? rawLabel
        : 'Release Date'
    results.push({
      label,
      value: `${mon} ${day}`,
      unit: yr || undefined,
    })
  }

  // "June 18, 2027" or "June 18"
  const litDateRe = new RegExp(
    `\\b(${monthNames})\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:,?\\s+(\\d{4}))?\\b`,
    'gi',
  )
  while ((m = litDateRe.exec(raw)) !== null) {
    const mon = MONTHS[m[1].toLowerCase()]
    const day = parseInt(m[2], 10)
    const yr = m[3] || ''
    if (!day || !mon) continue
    const val = `${mon} ${day}`
    if (results.some((r) => r.value === val)) continue
    const before = raw.slice(Math.max(0, m.index - 80), m.index)
    const titleMatch = before.match(/(?:is|directly,?|follows?|releases?|arrives?|launches?)\s+([A-Z][^.!?,]{2,42}?)\s+(?:on|in)?\s*$/i)
    const label = titleMatch ? titleMatch[1].replace(/\s+(?:on|is|follows)$/i, '').trim() : 'Date'
    results.push({
      label,
      value: val,
      unit: yr || undefined,
    })
  }

  return results
}

function normalizeSpokenNumbers(raw: string): string {
  let s = raw

  // 1. Spoken currency: "nineteen dollars and ninety-nine cents" -> "$19.99"
  const spokenCurrencyRe = new RegExp(
    `(${NUM_WORD}(?:[\\s-]+(?:and\\s+)?${NUM_WORD})*)\\s+(dollars?|bucks?|rupees?|euros?|pounds?)` +
      `(?:\\s+(?:and\\s+)?(${NUM_WORD}(?:[\\s-]+${NUM_WORD})*)\\s+(cents?|paise|pence))?`,
    'gi',
  )
  s = s.replace(spokenCurrencyRe, (full, majorRaw, currWord, minorRaw) => {
    const major = parseSpokenNumber(majorRaw)
    if (major === null) return full
    const minor = minorRaw ? (parseSpokenNumber(minorRaw) ?? 0) : 0
    const amount = major + minor / 100
    const sym = /rupee/i.test(currWord)
      ? '₹'
      : /euro/i.test(currWord)
        ? '€'
        : /pound/i.test(currWord)
          ? '£'
          : '$'
    return `${sym}${amount.toLocaleString('en-US', {
      minimumFractionDigits: minor > 0 ? 2 : 0,
      maximumFractionDigits: 2,
    })}`
  })

  // 2. Spoken percentages: "twenty-five percent" -> "25%"
  const spokenPctRe = new RegExp(
    `(${NUM_WORD}(?:[\\s-]+(?:point\\s+|and\\s+)?${NUM_WORD})*)\\s+percent(?:age)?`,
    'gi',
  )
  s = s.replace(spokenPctRe, (full, numRaw) => {
    const val = parseSpokenNumber(numRaw)
    return val === null ? full : `${val}%`
  })

  // 3. Spoken decimals & ratios: "seven point three out of ten" -> "7.3/10"
  const spokenRatioRe = new RegExp(
    `(${NUM_WORD}(?:[\\s-]+point\\s+${NUM_WORD})?)\\s+out\\s+of\\s+(${NUM_WORD}(?:[\\s-]+${NUM_WORD})*)`,
    'gi',
  )
  s = s.replace(spokenRatioRe, (full, numRaw, denRaw) => {
    const num = parseSpokenNumber(numRaw)
    const den = parseSpokenNumber(denRaw)
    return num === null || den === null ? full : `${num}/${den}`
  })

  // 4. Spoken range before currency: "from ninety-nine to $990" -> "from $99 to $990"
  const rangeLeadRe = new RegExp(
    `\\b(from|between)\\s+(${NUM_WORD}(?:[\\s-]+${NUM_WORD})*)\\s+(to|and)\\s+([$₹€£])`,
    'gi',
  )
  s = s.replace(rangeLeadRe, (full, prep, numRaw, conj, sym) => {
    const val = parseSpokenNumber(numRaw)
    return val === null ? full : `${prep} ${sym}${val.toLocaleString('en-US')} ${conj} ${sym}`
  })

  return s
}

const KNOWN_LABELS =
  /\b(free|starter|creator|pro|plus|ultra|enterprise|scale|business|team|basic|standard|premium|monthly|annual|yearly|min|max|average|total|price|cost|latency|memory|storage|speed|cpu|ram|gpu)\b/i

function pickCleanLabel(before: string, after: string, fallback: string): string {
  // Prefer a tier/metric keyword right after ("$6 a month for Starter") or right before ("Starter at $6")
  const afterMatch = after.match(
    new RegExp(`^\\s*(?:(?:a|per)\\s+(?:month|year|week|day)\\s+)?(?:for\\s+|on\\s+)?${KNOWN_LABELS.source}`, 'i'),
  )
  if (afterMatch) {
    const kw = afterMatch[1]
    return kw.charAt(0).toUpperCase() + kw.slice(1).toLowerCase()
  }

  const beforeWords = before.trim().split(/\s+/).slice(-6).join(' ')
  const beforeMatch = beforeWords.match(KNOWN_LABELS)
  if (beforeMatch) {
    const kw = beforeMatch[1]
    return kw.charAt(0).toUpperCase() + kw.slice(1).toLowerCase()
  }

  return fallback
}

function detectBrand(userPrompt: string, assistantText: string): {
  subject: string
  logoUrl?: string
  monogram: string
} {
  const combined = `${userPrompt} ${assistantText}`
  for (const [re, name, domain] of BRAND_DOMAINS) {
    if (re.test(combined)) {
      const favicon = `https://www.google.com/s2/favicons?domain=${domain}&sz=128`
      return {
        subject: name,
        logoUrl: `${BRIDGE_HTTP_URL}/img?url=${encodeURIComponent(favicon)}`,
        monogram: name.slice(0, 2).toUpperCase(),
      }
    }
  }

  // Fallback: any explicit domain mentioned
  const dom = combined.match(/\b([a-z0-9-]+\.(?:com|io|ai|org|dev|app|co|net))\b/i)
  if (dom) {
    const d = dom[1].toLowerCase()
    const favicon = `https://www.google.com/s2/favicons?domain=${d}&sz=128`
    const name = d.split('.')[0]
    return {
      subject: name.charAt(0).toUpperCase() + name.slice(1),
      logoUrl: `${BRIDGE_HTTP_URL}/img?url=${encodeURIComponent(favicon)}`,
      monogram: name.slice(0, 2).toUpperCase(),
    }
  }

  const clean = userPrompt
    .replace(
      /^(?:when\s+is|when\s+will|what(?:'s|\s+is|\s+are)|how\s+much\s+is|who\s+is|tell\s+me|show\s+me|find|get)\s+(?:the\s+)?(?:(?:release|launch|opening)\s+(?:date\s+)?(?:of|for)\s+|(?:price|cost|rating|score|review|population|weather)\s+(?:of|for)\s+|about\s+)?/i,
      '',
    )
    .replace(/[?.!]+$/, '')
    .trim()
  const displaySubject = clean
    .replace(/\s+(?:will\s+release|releases?|is\s+coming|coming\s+out)$/i, '')
    .trim()
  const firstWord = displaySubject.split(/\s+/)[0] || 'Data'
  return {
    subject: displaySubject || 'Data',
    monogram: firstWord.slice(0, 2).toUpperCase(),
  }
}

export function extractDataWidget(
  userPrompt: string,
  assistantText: string,
): DataWidgetData | null {
  const text = normalizeSpokenNumbers(assistantText)
  const metrics: DataMetric[] = []
  const seen = new Set<string>()

  // 1. Currency ranges: "$99 to $990 /mo" or "$99–$990"
  const rangeRe =
    /([$₹€£]\s?\d{1,3}(?:,\d{3})*(?:\.\d+)?|\$\d+(?:\.\d+)?)\s*(?:to|–|-)\s*([$₹€£]\s?\d{1,3}(?:,\d{3})*(?:\.\d+)?)/gi
  let m: RegExpExecArray | null
  while ((m = rangeRe.exec(text)) !== null) {
    const left = m[1].replace(/\s+/g, '')
    const right = m[2].replace(/\s+/g, '')
    const val = `${left}–${right}`
    const after = text.slice(m.index + m[0].length)
    const before = text.slice(Math.max(0, m.index - 48), m.index)
    const unit = detectPeriod(after)
    const label = pickCleanLabel(before, after, 'Higher Tiers')
    seen.add(left)
    seen.add(right)
    metrics.push({ label, value: val, unit: unit || undefined })
  }

  // 2. Single currencies: "$6", "$22", "₹1,999"
  const currRe = /([$₹€£])\s?(\d{1,3}(?:,\d{3})*(?:\.\d+)?|\d+(?:\.\d+)?)/g
  while ((m = currRe.exec(text)) !== null) {
    const val = `${m[1]}${m[2]}`
    if (seen.has(val)) continue
    seen.add(val)
    const after = text.slice(m.index + m[0].length)
    const before = text.slice(Math.max(0, m.index - 48), m.index)
    const unit = detectPeriod(after)
    const label = pickCleanLabel(before, after, `Plan ${metrics.length + 1}`)
    metrics.push({ label, value: val, unit: unit || undefined })
  }

  // 3. Ratings / ratios: "7.3/10", "4.5/5", "8.5 out of 10"
  const ratioRe = /(\d+(?:\.\d+)?)\s*(?:\/|out\s+of)\s*(\d+(?:\.\d+)?)/gi
  while ((m = ratioRe.exec(text)) !== null) {
    const val = m[1]
    const unit = `/${m[2]}`
    const key = `${val}${unit}`
    if (seen.has(key)) continue
    seen.add(key)
    const before = text.slice(Math.max(0, m.index - 56), m.index)
    const after = text.slice(m.index + m[0].length)
    const label = /\bimdb\b/i.test(before + userPrompt)
      ? 'IMDb Rating'
      : pickCleanLabel(before, after, 'Rating')
    metrics.push({ label, value: val, unit })
  }

  // 4. Percentages: "42%"
  const pctRe = /(\d+(?:\.\d+)?)\s?%/g
  while ((m = pctRe.exec(text)) !== null) {
    const val = `${m[1]}%`
    if (seen.has(val)) continue
    seen.add(val)
    const after = text.slice(m.index + m[0].length)
    const before = text.slice(Math.max(0, m.index - 48), m.index)
    const label = pickCleanLabel(before, after, 'Rate')
    metrics.push({ label, value: val })
  }

  // 4. Units: "120 ms", "16 GB"
  const unitRe =
    /\b(\d{1,3}(?:,\d{3})*(?:\.\d+)?|\d+(?:\.\d+)?)\s*(ms|GB|MB|TB|GHz|MHz|km|mi|kg|users?|seats?)\b/gi
  while ((m = unitRe.exec(text)) !== null) {
    const val = m[1]
    const unit = m[2]
    const key = `${val}${unit.toLowerCase()}`
    if (seen.has(key)) continue
    seen.add(key)
    const after = text.slice(m.index + m[0].length)
    const before = text.slice(Math.max(0, m.index - 48), m.index)
    const label = pickCleanLabel(before, after, unit.toUpperCase())
    metrics.push({ label, value: val, unit })
  }

  const wantsRating = /\b(?:rating|score|imdb|rotten|stars?)\b/i.test(userPrompt)
  const wantsPrice = /\b(?:price|cost|how\s+much|plan|subscription|fee)\b/i.test(userPrompt)
  const wantsDate = /\b(?:when|release|date|launch|schedule)\b/i.test(userPrompt)

  const isUncertain =
    /\b(?:don't know|do not know|couldn't find|could not find|no confirmed|not announced|unable to|hit your limit|rate limit|resets)\b/i.test(
      assistantText,
    )
  // Only extract dates when the user actually asked about a date/release/schedule,
  // or when the answer explicitly states a release/event date — never let a
  // stray "as of Dec 23" timestamp hijack a "Who is..." or "What is..." answer.
  const hasEventDate = /\b(?:release|scheduled|premier|launch|born|founded)\b/i.test(assistantText)
  const dates =
    isUncertain || (!wantsDate && !hasEventDate) || (wantsRating && !wantsDate) || (wantsPrice && !wantsDate)
      ? []
      : extractDates(assistantText)
  for (const d of dates) {
    if (!seen.has(d.value)) {
      seen.add(d.value)
      metrics.push(d)
    }
  }

  const brand = detectBrand(userPrompt, assistantText)
  const isActionAck =
    /^(?:done|sure|okay|alright|opened|opening|closed|cleared|it is open|is open in your browser)\b/i.test(
      assistantText.trim(),
    )

  const isGreetingOrAck =
    /^(?:at your service|hello|hi|hey|done|sure|okay|alright|opened|opening|closed|cleared|i'm afraid|it is open|is open in your browser)\b/i.test(
      assistantText.trim(),
    )

  // Time / Date -> dedicated compact Clock card
  const timeMatch = assistantText.match(/\bIt is (\d{1,2}:\d{2}\s*(?:AM|PM))\b/i)
  const askedTime =
    /\b(?:what(?:'s|\s+is)?\s+(?:the\s+)?(?:current\s+)?time|what\s+time\s+is\s+it|time\s+now|tell\s+me\s+the\s+time)\b/i.test(
      userPrompt,
    )
  if (timeMatch || askedTime) {
    const now = new Date()
    const today = now.toLocaleDateString('en-US', {
      weekday: 'short',
      month: 'short',
      day: 'numeric',
    })
    const numericTime = timeMatch
      ? timeMatch[1].toUpperCase()
      : now.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }).toUpperCase()
    return {
      id: `dw-${Date.now()}`,
      visualType: 'clock',
      subject: 'Local Time',
      subtitle: today,
      monogram: 'TM',
      metrics: [{ label: today, value: numericTime }],
    }
  }

  const dateMatch = assistantText.match(/\bToday is ([A-Za-z]+,\s+[A-Za-z]+\s+\d{1,2},\s+\d{4})\b/i)
  if (dateMatch) {
    return {
      id: `dw-${Date.now()}`,
      visualType: 'clock',
      subject: 'Date',
      monogram: 'DT',
      metrics: [{ label: 'Today', value: dateMatch[1] }],
    }
  }

  // Math -> dedicated compact Stat card
  const mathAns = assistantText.match(/^That is (-?\d+(?:\.\d+)?), sir\.?$/i)
  if (mathAns) {
    return {
      id: `dw-${Date.now()}`,
      visualType: 'stat',
      subject: userPrompt.replace(/[?.!]+$/, '').trim(),
      monogram: '=',
      metrics: [{ label: 'Result', value: mathAns[1] }],
    }
  }

  // General informational fallback: if it's a real data/fact answer with no
  // numeric metrics, show 1 concise fact card (skip greetings/error acks).
  if (!metrics.length) {
    if (isGreetingOrAck || isActionAck || assistantText.trim().length < 24) return null
    const concise = text
      .replace(/,\s*sir\.?$/i, '')
      .replace(/\b[a-z0-9.-]+\.(?:org|com|net|io|ai|co|in|uk)\b/gi, '')
      .replace(/^[^.!?]{0,80}?\s[-–|]\s*(?:Wikipedia|IMDb|Britannica|Forbes|Bloomberg|TechCrunch|The Verge)\b\s*/i, '')
      .replace(/^[^.]*?\bis\s+(?:an?\s+)?(?=(?:Indian|American|British|Canadian|Australian)\b)/i, (m) => m)
      .trim()
    if (!concise) return null
    metrics.push({
      label: 'Info',
      value: concise.length > 420 ? `${concise.slice(0, 418)}…` : concise,
    })
  }

  // Pick the most specific subject for the header & image lookup
  const leadSubject = assistantText.match(
    /^([A-Z][A-Za-z0-9:'\- ]{1,40}?)\s+(?:is|was|will|has|have|costs?|starts?|releases?|opens?|holds?|scored)\b/,
  )?.[1]?.trim()
  const movieOrTitle = assistantText.match(
    /(?:for|of|is|about)\s+([A-Z][A-Za-z0-9:'\- ]{2,36}?)(?:\s+(?:is|has|on|in|was|from|and|or)\b|,|\.)/,
  )?.[1]?.trim()

  const pickedSubject =
    (movieOrTitle && !/^(?:IMDb|Marvel|Google|ElevenLabs|scheduled|set|slated)$/i.test(movieOrTitle)
      ? movieOrTitle
      : '') ||
    (leadSubject && !/^(?:The|It|This|That|There|Here|Yes|No)$/i.test(leadSubject)
      ? leadSubject
      : '') ||
    brand.subject

  const hasFreeTier = /\bfree\s+tier\b/i.test(assistantText)
  const finalMetrics =
    hasFreeTier && metrics.length < 4 && !metrics.some((x) => x.label === 'Free')
      ? [{ label: 'Free Tier', value: '$0', unit: '/mo' }, ...metrics].slice(0, 4)
      : metrics.slice(0, 4)

  return {
    id: `dw-${Date.now()}`,
    visualType: brand.logoUrl ? 'entity' : 'none',
    subject: pickedSubject,
    logoUrl: brand.logoUrl,
    monogram: pickedSubject.slice(0, 2).toUpperCase(),
    metrics: finalMetrics,
  }
}
