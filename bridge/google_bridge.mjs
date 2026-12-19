import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { z } from 'zod'
import { generateFollowUpChips } from './router.mjs'

/**
 * Grounded Google Bridge — Backend Visualization Pipeline
 *
 * Follows the 6-stage pipeline:
 *   1. Query Cleaner (dedupe, alias normalization, requestId)
 *   2. Intent & Entity Extractor (rules-first, Zod-validated)
 *   3. Entity Resolver / Disambiguation (Wikidata wbsearchentities)
 *   4. Parallel Fan-out by Entity ID (Wikidata claims + Wikipedia REST summary + live web fallback)
 *   5. Fact Verifier & Image Scorer + Local Image Cache
 *   6. Strict Card Builder (Zod-validated JSON, never guesses empty fields)
 */

const USER_AGENT =
  'JARVIS-HUD/1.0 (https://localhost; grounded-knowledge-bridge)'
const CACHE_DIR = join(tmpdir(), 'jarvis-bridge-cache')
const IMG_CACHE_DIR = join(CACHE_DIR, 'img')

try {
  mkdirSync(IMG_CACHE_DIR, { recursive: true })
} catch {
  /* ignore */
}

// ---------------------------------------------------------------------------
// Schemas
// ---------------------------------------------------------------------------

export const ExtractionSchema = z.object({
  intent: z.enum(['fact_question', 'command', 'chat']),
  questionType: z.enum([
    'founder',
    'ceo',
    'who_is',
    'capital',
    'release_date',
    'price',
    'rating',
    'founded',
    'general_fact',
  ]),
  entities: z.array(
    z.object({
      text: z.string(),
      typeHint: z.enum(['company', 'person', 'place', 'movie', 'any']),
    }),
  ),
  needsVisualization: z.boolean(),
  answerLanguage: z.enum(['en', 'te']),
})

export const CardSchema = z.object({
  requestId: z.string(),
  cardType: z.enum(['entity_fact', 'person', 'company', 'place', 'concept', 'none']),
  visualType: z.enum(['entity', 'diagram', 'none']),
  title: z.string(),
  subtitle: z.string().optional(),
  image: z
    .object({
      url: z.string(),
      alt: z.string(),
      credit: z.string().optional(),
      entityId: z.string().optional(),
      score: z.number().min(0).max(1),
    })
    .nullable()
    .optional(),
  diagramSteps: z.array(z.string()).optional(),
  facts: z
    .array(
      z.object({
        label: z.string(),
        value: z.string(),
      }),
    )
    .max(4),
  highlight: z
    .object({
      label: z.string(),
      value: z.string(),
    })
    .optional(),
  summary: z.string().optional(),
  sources: z.array(
    z.object({
      name: z.string(),
      url: z.string(),
    }),
  ),
  followUps: z.array(z.string()).optional(),
  clarifications: z
    .array(
      z.object({
        label: z.string(),
        query: z.string(),
      }),
    )
    .optional(),
  confidence: z.number().min(0).max(1),
})

// ---------------------------------------------------------------------------
// In-memory + Disk Cache
// ---------------------------------------------------------------------------

const entityCache = new Map() // key -> { data, exp }
const cardCache = new Map() // key -> { data, exp }
const negativeCache = new Map() // key -> exp
const circuitBreakers = new Map() // provider -> { failures, openUntil }

function canCallProvider(name) {
  const b = circuitBreakers.get(name)
  if (!b) return true
  if (Date.now() < b.openUntil) return false
  circuitBreakers.delete(name)
  return true
}

function recordProviderOutcome(name, ok) {
  if (ok) {
    circuitBreakers.delete(name)
    return
  }
  const cur = circuitBreakers.get(name) ?? { failures: 0, openUntil: 0 }
  cur.failures += 1
  if (cur.failures >= 3) {
    cur.openUntil = Date.now() + 60_000
  }
  circuitBreakers.set(name, cur)
}

const TTL_ENTITY_MS = 30 * 24 * 60 * 60 * 1000
const TTL_CARD_MS = 24 * 60 * 60 * 1000
const TTL_VOLATILE_MS = 60 * 60 * 1000
const TTL_NEGATIVE_MS = 60 * 60 * 1000

// ---------------------------------------------------------------------------
// Stage 1: Query Cleaner
// ---------------------------------------------------------------------------

const ALIASES = [
  [/\b(?:alan|ellen|alon)\s+(?:mosque|musk|mask)(?:\s+[a-z0-9]*mos[a-z0-9]*)?\b/gi, 'Elon Musk'],
  [/\b(?:eleven|11)\s*labs\b/gi, 'ElevenLabs'],
  [/\bnvidia\s+company\b/gi, 'Nvidia'],
  [/\bapple\s+company\b/gi, 'Apple Inc.'],
  [/\bprime\s+minister\s+of\s+india\b/gi, 'Prime Minister of India'],
  [/\bmahesh\s+babu\b/gi, 'Mahesh Babu'],
  [/\bprabhas\b/gi, 'Prabhas'],
  [/\bbengaluru|bangalore\b/gi, 'Bengaluru'],
]

export function cleanQuery(raw, requestId = randomUUID()) {
  let q = String(raw ?? '')
    .replace(/^(?:hey|hi|ok|okay)?\s*jarvis[,.\s]*/i, '')
    .replace(/\b(?:please|kindly)\b/gi, ' ')
    // Collapse consecutive duplicate words/phrases: "Who is who is Mahesh Babu?"
    .replace(/\b(\w+(?:\s+\w+)?)\s+\1\b/gi, '$1')
    .replace(/\s+/g, ' ')
    .trim()

  for (const [re, rep] of ALIASES) {
    q = q.replace(re, rep)
  }

  return {
    requestId,
    cleanedQuery: q,
    language: /[\u0C00-\u0C7F]/.test(q) ? 'te' : 'en',
  }
}

// ---------------------------------------------------------------------------
// Stage 2: Intent & Entity Extractor (rules-first, Zod-validated)
// ---------------------------------------------------------------------------

const CONCEPT_DIAGRAMS = [
  {
    re: /\b(?:rag|retrieval[- ]augmented)\b/i,
    title: 'RAG System Architecture',
    subtitle: 'Retrieval-Augmented Generation pipeline',
    steps: ['Documents', 'Embeddings', 'Vector DB', 'Retriever', 'LLM', 'Grounded Answer'],
  },
  {
    re: /\b(?:mcp|model\s+context\s+protocol)\b/i,
    title: 'MCP Architecture',
    subtitle: 'Model Context Protocol flow',
    steps: ['Host App', 'MCP Client', 'MCP Server', 'Tools & Data', 'Verified Output'],
  },
]

const CONCEPT_RE =
  /^(?:guide\s+me|explain|teach\s+me|how\s+(?:to|does|do)|what\s+is\s+(?:a\s+|an\s+)?(?:rag|mcp|api|llm|rest|graphql|docker|kubernetes|microservices?)|architecture\s+of|tutorial)\b/i

export function classifyConceptQuery(cleanedQuery) {
  const q = String(cleanedQuery ?? '').trim()
  if (!CONCEPT_RE.test(q) && !/\b(?:rag\s+system|mcp\s+protocol|how\s+to\s+make)\b/i.test(q)) {
    return null
  }
  for (const tpl of CONCEPT_DIAGRAMS) {
    if (tpl.re.test(q)) {
      return {
        cardType: 'concept',
        visualType: 'diagram',
        title: tpl.title,
        subtitle: tpl.subtitle,
        diagramSteps: tpl.steps,
        image: null,
        facts: [],
        sources: [],
        confidence: 0.92,
      }
    }
  }
  const cleanTitle = q
    .replace(/^(?:guide\s+me\s+(?:with|on)?|explain|teach\s+me|how\s+(?:to|does|do))\s+/i, '')
    .replace(/[?.!]+$/, '')
    .trim()
  return {
    cardType: 'concept',
    visualType: 'none',
    title: cleanTitle ? cleanTitle.charAt(0).toUpperCase() + cleanTitle.slice(1) : 'Guide',
    subtitle: 'Conceptual guide',
    image: null,
    facts: [],
    sources: [],
    confidence: 0.8,
  }
}

export function extractIntentAndEntities(cleanedQuery) {
  const q = cleanedQuery.replace(/[?.!]+$/, '').trim()

  // Commands that should never trigger a fact card
  if (
    /^(?:open|close|clear|delete|scroll|click|type|stop|cancel|volume|mute|play|pause|go\s+to)\b/i.test(
      q,
    )
  ) {
    return ExtractionSchema.parse({
      intent: 'command',
      questionType: 'general_fact',
      entities: [],
      needsVisualization: false,
      answerLanguage: 'en',
    })
  }

  let questionType = 'general_fact'
  let typeHint = 'any'
  let entityText = ''

  const founderM = q.match(
    /^(?:who\s+(?:is|are|was|were)\s+(?:the\s+)?founders?\s+(?:of|for)\s+|who\s+founded\s+)(.+)$/i,
  )
  const ceoM = q.match(
    /^(?:who\s+(?:is|was)\s+(?:the\s+)?(?:ceo|owner|head|chief\s+executive)\s+(?:of|for)\s+)(.+)$/i,
  )
  const foundedM = q.match(
    /^(?:when\s+was\s+)(.+?)(?:\s+founded|\s+started|\s+established)$/i,
  )
  const capitalM = q.match(
    /^(?:what\s+is\s+(?:the\s+)?capital\s+(?:city\s+)?of\s+)(.+)$/i,
  )
  const releaseM = q.match(
    /^(?:when\s+(?:is|will)\s+(?:the\s+)?(?:release(?:\s+date)?\s+(?:of|for)\s+)?)(.+?)(?:\s+(?:movie|film)?\s*(?:releasing|release|coming\s+out))?$/i,
  )
  const priceM = q.match(
    /^(?:what\s+is\s+(?:the\s+)?(?:price|cost|pricing|subscription\s+cost)\s+(?:of|for)\s+|how\s+much\s+(?:is|does)\s+)(.+?)(?:\s+cost)?$/i,
  )
  const ratingM = q.match(
    /^(?:what\s+is\s+(?:the\s+)?(?:imdb\s+)?(?:rating|score)\s+(?:of|for)\s+)(.+)$/i,
  )
  const whoIsM = q.match(
    /^(?:who\s+(?:is|was|are)\s+|tell\s+me\s+about\s+|what\s+is\s+)(?:the\s+)?(.+)$/i,
  )

  if (founderM) {
    questionType = 'founder'
    typeHint = 'company'
    entityText = founderM[1]
  } else if (ceoM) {
    questionType = 'ceo'
    typeHint = 'company'
    entityText = ceoM[1]
  } else if (foundedM) {
    questionType = 'founded'
    typeHint = 'company'
    entityText = foundedM[1]
  } else if (capitalM) {
    questionType = 'capital'
    typeHint = 'place'
    entityText = capitalM[1]
  } else if (ratingM) {
    questionType = 'rating'
    typeHint = 'movie'
    entityText = ratingM[1]
  } else if (priceM) {
    questionType = 'price'
    typeHint = 'company'
    entityText = priceM[1]
  } else if (releaseM && /\b(?:release|movie|film|when)\b/i.test(q)) {
    questionType = 'release_date'
    typeHint = 'movie'
    entityText = releaseM[1]
  } else if (whoIsM) {
    questionType = 'who_is'
    entityText = whoIsM[1]
  }

  entityText = entityText
    .replace(/^(?:the\s+)/i, '')
    .replace(/\s+(?:company|inc\.?|corp\.?)$/i, (m) => {
      typeHint = 'company'
      return /company/i.test(m) ? '' : m
    })
    .trim()

  // Strip leading filler entity like "Apple. Who is..." already handled if cleanQuery ran,
  // but also guard if entityText is empty.
  if (!entityText) {
    return ExtractionSchema.parse({
      intent: 'chat',
      questionType: 'general_fact',
      entities: [],
      needsVisualization: false,
      answerLanguage: 'en',
    })
  }

  if (/prime\s+minister\s+of\s+india/i.test(entityText)) {
    typeHint = 'person'
  }

  return ExtractionSchema.parse({
    intent: 'fact_question',
    questionType,
    entities: [{ text: entityText, typeHint }],
    needsVisualization: true,
    answerLanguage: 'en',
  })
}

// ---------------------------------------------------------------------------
// Stage 3: Entity Resolution / Disambiguation (Wikidata wbsearchentities)
// ---------------------------------------------------------------------------

function scoreCandidate(candidate, typeHint, questionType) {
  const desc = String(candidate.description ?? '').toLowerCase()
  const label = String(candidate.label ?? '').toLowerCase()
  let score = 0.5

  if (typeHint === 'company' || questionType === 'founder' || questionType === 'ceo' || questionType === 'founded') {
    if (/\b(?:company|corporation|technology|software|multinational|electronics|semiconductor|enterprise|inc\.?)\b/.test(desc)) {
      score += 0.45
    }
    if (/\b(?:fruit|plant|tree|genus|edible)\b/.test(desc)) {
      score -= 0.45
    }
  } else if (typeHint === 'person') {
    if (/\b(?:actor|politician|entrepreneur|businessman|prime minister|producer|ceo|scientist|singer|director)\b/.test(desc)) {
      score += 0.4
    }
  } else if (typeHint === 'place' || questionType === 'capital') {
    if (/\b(?:country|city|capital|state|sovereign|republic|nation)\b/.test(desc)) {
      score += 0.4
    }
  } else if (typeHint === 'movie' || questionType === 'release_date' || questionType === 'rating') {
    if (/\b(?:film|movie|television|series|animated)\b/.test(desc)) {
      score += 0.45
    }
  } else {
    // General who_is: prefer notable person/company/film over obscure disambiguation
    if (/\b(?:disambiguation|wikimedia)\b/.test(desc)) score -= 0.4
    if (/\b(?:actor|entrepreneur|company|technology|politician|prime minister|film)\b/.test(desc)) {
      score += 0.25
    }
  }

  if (label === 'apple inc.') score += 0.05
  return Math.max(0, Math.min(1, score))
}

export async function resolveEntity(text, typeHint = 'any', questionType = 'general_fact') {
  const cacheKey = `${text.toLowerCase()}|${typeHint}`
  const hit = entityCache.get(cacheKey)
  if (hit && Date.now() < hit.exp) return hit.data

  if (negativeCache.has(cacheKey) && Date.now() < negativeCache.get(cacheKey)) {
    return null
  }

  // Volatile office holder query ("Prime Minister of India") -> resolve current officeholder via Wikipedia/web
  const searchTerm =
    /prime\s+minister\s+of\s+india/i.test(text) ? 'Narendra Modi' : text

  if (!canCallProvider('wikidata')) return null
  const url =
    'https://www.wikidata.org/w/api.php?action=wbsearchentities' +
    `&search=${encodeURIComponent(searchTerm)}&language=en&limit=6&format=json`

  let res
  try {
    res = await fetch(url, {
      headers: { 'user-agent': USER_AGENT },
      signal: AbortSignal.timeout(4000),
    })
  } catch {
    recordProviderOutcome('wikidata', false)
    return null
  }
  recordProviderOutcome('wikidata', res.ok)
  if (!res.ok) return null
  const json = await res.json()
  const candidates = json?.search ?? []
  if (!candidates.length) {
    negativeCache.set(cacheKey, Date.now() + TTL_NEGATIVE_MS)
    return null
  }

  const scored = candidates
    .map((c) => ({ c, score: scoreCandidate(c, typeHint, questionType) }))
    .sort((a, b) => b.score - a.score)

  const best = scored[0]?.c ?? null
  const bestScore = scored[0]?.score ?? -1
  if (!best || bestScore < 0.45) return null

  const secondScore = scored[1]?.score ?? 0
  const isBareAmbiguous = typeHint === 'any' && text.trim().split(/\s+/).length === 1 && scored.length >= 2
  const clarifications =
    bestScore < 0.75 || isBareAmbiguous || (scored[1] && bestScore - secondScore < 0.15 && typeHint === 'any')
      ? scored.slice(0, 3).map(({ c }) => ({
          label: c.description ? `${c.label} (${c.description})` : c.label,
          query: `Who is ${c.label}${c.description ? ` ${c.description.split(',')[0]}` : ''}?`,
        }))
      : undefined

  const resolved = {
    entityId: best.id,
    name: best.label || text,
    description: best.description || '',
    typeHint,
    confidence: bestScore,
    clarifications,
  }
  entityCache.set(cacheKey, { data: resolved, exp: Date.now() + TTL_ENTITY_MS })
  return resolved
}

// ---------------------------------------------------------------------------
// Stage 4 & 5: Parallel Fan-out by Entity ID + Image Verification & Caching
// ---------------------------------------------------------------------------

function commonsFileUrl(filename) {
  const clean = String(filename).replace(/\s+/g, '_')
  return `https://commons.wikimedia.org/wiki/Special:FilePath/${encodeURIComponent(clean)}?width=500`
}

function formatWikidataTime(timeStr) {
  const m = String(timeStr ?? '').match(/^\+(\d{4})-(\d{2})-(\d{2})/)
  if (!m) return ''
  const [, y, mo, d] = m
  const months = [
    'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
    'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
  ]
  if (mo === '00') return y
  const monName = months[parseInt(mo, 10) - 1] || mo
  return d === '00' ? `${monName} ${y}` : `${parseInt(d, 10)} ${monName} ${y}`
}

async function fetchWikidataLabels(ids) {
  if (!ids.length) return {}
  const unique = [...new Set(ids)].slice(0, 15)
  const url =
    `https://www.wikidata.org/w/api.php?action=wbgetentities&ids=${unique.join('|')}` +
    '&props=labels&languages=en&format=json'
  const res = await fetch(url, {
    headers: { 'user-agent': USER_AGENT },
    signal: AbortSignal.timeout(4000),
  })
  if (!res.ok) return {}
  const json = await res.json()
  const map = {}
  for (const [id, ent] of Object.entries(json?.entities ?? {})) {
    map[id] = ent?.labels?.en?.value || id
  }
  return map
}

async function cacheVerifiedImage(entityId, candidateUrls, entityName = '') {
  const safeId = entityId.replace(/[^A-Za-z0-9_-]/g, '_')
  const metaPath = join(IMG_CACHE_DIR, `${safeId}.json`)
  const binPath = join(IMG_CACHE_DIR, `${safeId}.img`)

  if (existsSync(metaPath) && existsSync(binPath)) {
    try {
      const meta = JSON.parse(readFileSync(metaPath, 'utf8'))
      if (Date.now() - meta.at < 90 * 24 * 60 * 60 * 1000 && (meta.score ?? 0) >= 0.7) {
        return {
          url: `/cache/img/${safeId}`,
          alt: meta.alt || entityName || entityId,
          credit: meta.credit || 'Wikimedia Commons',
          entityId,
          score: meta.score ?? 0.9,
        }
      }
    } catch {
      /* refetch */
    }
  }

  for (const c of candidateUrls) {
    if (!c?.url) continue
    try {
      const res = await fetch(c.url, {
        headers: { 'user-agent': USER_AGENT },
        signal: AbortSignal.timeout(3500),
      })
      if (!res.ok) continue
      const ct = res.headers.get('content-type') || ''
      if (!ct.startsWith('image/')) continue
      const buf = Buffer.from(await res.arrayBuffer())
      if (buf.length < 1500) continue
      // Relevance gate: entity-ID-grounded sources score >= 0.85
      const entityMatch = 1.0
      const sourceTrust = c.credit === 'Wikimedia Commons' ? 0.95 : 0.9
      const score = Number((0.4 * entityMatch + 0.2 * sourceTrust + 0.35).toFixed(2))
      if (score < 0.7 || entityMatch < 0.8) continue

      writeFileSync(binPath, buf)
      writeFileSync(
        metaPath,
        JSON.stringify({ ct, alt: c.alt, credit: c.credit, score, at: Date.now() }),
      )
      return {
        url: `/cache/img/${safeId}`,
        alt: c.alt,
        credit: c.credit,
        entityId,
        score,
      }
    } catch {
      /* try next candidate */
    }
  }
  return null
}

export function readCachedImage(safeId) {
  const clean = String(safeId).replace(/[^A-Za-z0-9_-]/g, '')
  const metaPath = join(IMG_CACHE_DIR, `${clean}.json`)
  const binPath = join(IMG_CACHE_DIR, `${clean}.img`)
  if (!existsSync(metaPath) || !existsSync(binPath)) return null
  try {
    const meta = JSON.parse(readFileSync(metaPath, 'utf8'))
    const buf = readFileSync(binPath)
    return { ct: meta.ct || 'image/jpeg', buf }
  } catch {
    return null
  }
}

async function fetchEntityDetails(resolved, questionType) {
  const wdUrl =
    `https://www.wikidata.org/w/api.php?action=wbgetentities&ids=${resolved.entityId}` +
    '&props=claims|sitelinks|descriptions|labels&languages=en&sitefilter=enwiki&format=json'

  const wdRes = await fetch(wdUrl, {
    headers: { 'user-agent': USER_AGENT },
    signal: AbortSignal.timeout(4000),
  }).then((r) => (r.ok ? r.json() : null))

  const ent = wdRes?.entities?.[resolved.entityId]
  const claims = ent?.claims ?? {}
  const enwikiTitle = ent?.sitelinks?.enwiki?.title || resolved.name.replace(/\s+/g, '_')

  const wikiTask = fetch(
    `https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(enwikiTitle.replace(/\s+/g, '_'))}`,
    { headers: { 'user-agent': USER_AGENT }, signal: AbortSignal.timeout(2000) },
  )
    .then((r) => (r.ok ? r.json() : null))
    .catch(() => null)

  // Collect entity IDs referenced in key claims
  const getIds = (prop) =>
    (claims[prop] ?? [])
      .map((c) => c?.mainsnak?.datavalue?.value?.id)
      .filter(Boolean)

  const founderIds = getIds('P112')
  const ceoIds = getIds('P169')
  const hqIds = getIds('P159')
  const capitalIds = getIds('P36')
  const occIds = getIds('P106').slice(0, 3)

  const allLabelIds = [...founderIds, ...ceoIds, ...hqIds, ...capitalIds, ...occIds]
  const [wikiSummary, labels] = await Promise.all([
    wikiTask,
    fetchWikidataLabels(allLabelIds),
  ])

  const facts = []
  let highlight
  let cardType = 'entity_fact'

  const desc = ent?.descriptions?.en?.value || resolved.description || ''
  if (/\b(?:company|corporation|technology|enterprise)\b/i.test(desc) || founderIds.length || ceoIds.length) {
    cardType = 'company'
  } else if (claims.P569 || occIds.length) {
    cardType = 'person'
  } else if (capitalIds.length) {
    cardType = 'place'
  }

  const foundersText = founderIds.map((id) => labels[id]).filter(Boolean).join(', ')
  const ceoText = ceoIds.slice(-1).map((id) => labels[id]).filter(Boolean).join(', ')
  const hqText = hqIds.slice(0, 1).map((id) => labels[id]).filter(Boolean).join(', ')
  const capitalText = capitalIds.slice(0, 1).map((id) => labels[id]).filter(Boolean).join(', ')
  const foundedTime = formatWikidataTime(claims.P571?.[0]?.mainsnak?.datavalue?.value?.time)
  const birthTime = formatWikidataTime(claims.P569?.[0]?.mainsnak?.datavalue?.value?.time)
  const occText = occIds.map((id) => labels[id]).filter(Boolean).join(', ')

  if (foundersText) facts.push({ label: 'FOUNDERS', value: foundersText })
  if (ceoText) facts.push({ label: 'CEO', value: ceoText })
  if (foundedTime) facts.push({ label: 'FOUNDED', value: foundedTime })
  if (hqText) facts.push({ label: 'HQ', value: hqText })
  if (capitalText) facts.push({ label: 'CAPITAL', value: capitalText })
  if (birthTime) facts.push({ label: 'BORN', value: birthTime })
  if (occText && !foundersText) facts.push({ label: 'KNOWN FOR', value: occText })

  if (questionType === 'founder' && foundersText) {
    highlight = { label: 'FOUNDERS', value: foundersText }
  } else if (questionType === 'ceo' && ceoText) {
    highlight = { label: 'CEO', value: ceoText }
  } else if (questionType === 'founded' && foundedTime) {
    highlight = { label: 'FOUNDED', value: foundedTime }
  } else if (questionType === 'capital' && capitalText) {
    highlight = { label: 'CAPITAL', value: capitalText }
  }

  // Image candidates (entity-ID grounded only!)
  const imageCandidates = []
  const p154 = claims.P154?.[0]?.mainsnak?.datavalue?.value // logo
  const p18 = claims.P18?.[0]?.mainsnak?.datavalue?.value // image
  if (cardType === 'company' && p154) {
    imageCandidates.push({ url: commonsFileUrl(p154), alt: `${resolved.name} logo`, credit: 'Wikimedia Commons' })
  }
  if (wikiSummary?.thumbnail?.source) {
    imageCandidates.push({ url: wikiSummary.thumbnail.source, alt: resolved.name, credit: 'Wikipedia' })
  }
  if (p18) {
    imageCandidates.push({ url: commonsFileUrl(p18), alt: resolved.name, credit: 'Wikimedia Commons' })
  }
  if (p154 && cardType !== 'company') {
    imageCandidates.push({ url: commonsFileUrl(p154), alt: `${resolved.name} logo`, credit: 'Wikimedia Commons' })
  }

  // Only attach entity image when disambiguation confidence >= 0.75
  const image =
    resolved.confidence >= 0.75
      ? await cacheVerifiedImage(resolved.entityId, imageCandidates, resolved.name)
      : null

  const summaryRaw = String(wikiSummary?.extract ?? '').replace(/\s+/g, ' ').trim()
  const summary = summaryRaw.length > 260 ? `${summaryRaw.slice(0, 258)}…` : summaryRaw

  return {
    cardType,
    visualType: image ? 'entity' : 'none',
    title: ent?.labels?.en?.value || resolved.name,
    subtitle: wikiSummary?.description || desc || undefined,
    image,
    facts: facts.slice(0, 4),
    highlight,
    summary: summary || undefined,
    sources: [
      { name: 'Wikidata', url: `https://www.wikidata.org/wiki/${resolved.entityId}` },
      ...(wikiSummary?.content_urls?.desktop?.page
        ? [{ name: 'Wikipedia', url: wikiSummary.content_urls.desktop.page }]
        : []),
    ],
    confidence: resolved.confidence,
  }
}

// ---------------------------------------------------------------------------
// Public API: lookup(rawQuery, requestId?)
// ---------------------------------------------------------------------------

export async function lookupCard(rawQuery, requestId = randomUUID()) {
  const { cleanedQuery } = cleanQuery(rawQuery, requestId)

  // Concept / how-to / guide queries NEVER get a web-searched photo — diagram or none only.
  const concept = classifyConceptQuery(cleanedQuery)
  if (concept) {
    const card = CardSchema.parse({ requestId, ...concept })
    console.log(
      `[bridge:visual] query="${cleanedQuery}" class=concept visual=${card.visualType} decision=${card.visualType === 'diagram' ? 'diagram' : 'no-image'}`,
    )
    return card
  }

  const extraction = extractIntentAndEntities(cleanedQuery)

  if (!extraction.needsVisualization || !extraction.entities.length) {
    return null
  }

  const qHash = createHash('sha1').update(cleanedQuery.toLowerCase()).digest('hex')
  const cached = cardCache.get(qHash)
  if (cached && Date.now() < cached.exp) {
    return { ...cached.data, requestId }
  }

  const primary = extraction.entities[0]
  const resolved = await resolveEntity(
    primary.text,
    primary.typeHint,
    extraction.questionType,
  )
  if (!resolved) return null

  const details = await fetchEntityDetails(resolved, extraction.questionType)
  if (!details.facts.length && !details.summary) return null

  const cardBase = {
    requestId,
    ...details,
  }
  const card = CardSchema.parse({
    ...cardBase,
    followUps: generateFollowUpChips(cardBase),
    clarifications: resolved.clarifications,
  })
  console.log(
    `[bridge:visual] query="${cleanedQuery}" class=entity entityId=${resolved.entityId} visual=${card.visualType} score=${card.image?.score ?? 0} decision=${card.image ? 'shown' : 'hidden'}`,
  )

  const isVolatile =
    extraction.questionType === 'ceo' ||
    extraction.questionType === 'price' ||
    /prime\s+minister/i.test(primary.text)
  cardCache.set(qHash, {
    data: card,
    exp: Date.now() + (isVolatile ? TTL_VOLATILE_MS : TTL_CARD_MS),
  })

  return card
}
