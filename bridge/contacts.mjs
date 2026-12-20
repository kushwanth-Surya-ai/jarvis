import { execFile, execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const SWIFT_SRC = join(__dirname, 'contacts_helper.swift')
const DATA_DIR = join(homedir(), '.jarvis')
const BIN_DIR = join(DATA_DIR, 'bin')
const HELPER_BIN = join(BIN_DIR, 'jarvis-contacts')
const ALIAS_FILE = join(DATA_DIR, 'contacts-aliases.json')

const CONFIRM_TTL_MS = 30_000

const RELATION_SYNONYMS = {
  mom: ['mom', 'mother', 'amma', 'mummy', 'maa', 'mamma', 'mommy'],
  dad: ['dad', 'father', 'nanna', 'papa', 'appa', 'daddy'],
  brother: ['brother', 'anna', 'annaya', 'thammudu', 'bro'],
  sister: ['sister', 'akka', 'chelli', 'sis'],
  wife: ['wife', 'spouse', 'partner'],
  husband: ['husband', 'spouse', 'partner'],
  friend: ['friend', 'dost', 'buddy'],
}

const RELATION_CANONICAL = new Map()
for (const [canon, list] of Object.entries(RELATION_SYNONYMS)) {
  for (const term of list) RELATION_CANONICAL.set(term, canon)
}

export function redactPhone(phone) {
  const s = String(phone ?? '').trim()
  if (!s) return ''
  const digits = s.replace(/\D/g, '')
  if (digits.length <= 4) return '****'
  return `${s.slice(0, 3)}***${digits.slice(-2)}`
}

function normalizeText(str) {
  return String(str ?? '')
    .toLowerCase()
    .replace(/['’]s\b/g, '')
    .replace(/[^\p{L}\p{N}\s+]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function consonantSkeleton(str) {
  return normalizeText(str)
    .replace(/th/g, 't')
    .replace(/dh/g, 'd')
    .replace(/bh/g, 'b')
    .replace(/ph/g, 'f')
    .replace(/sh/g, 's')
    .replace(/kh/g, 'k')
    .replace(/[aeiou\s]/g, '')
}

function levenshtein(a, b) {
  const m = a.length
  const n = b.length
  if (!m) return n
  if (!n) return m
  const dp = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0))
  for (let i = 0; i <= m; i++) dp[i][0] = i
  for (let j = 0; j <= n; j++) dp[0][j] = j
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost)
    }
  }
  return dp[m][n]
}

function fuzzyRatio(a, b) {
  const na = normalizeText(a)
  const nb = normalizeText(b)
  if (!na || !nb) return 0
  if (na === nb) return 1
  if (nb.includes(na) || na.includes(nb)) {
    return 0.88 * (Math.min(na.length, nb.length) / Math.max(na.length, nb.length)) + 0.1
  }
  const maxLen = Math.max(na.length, nb.length)
  const baseSim = 1 - levenshtein(na, nb) / maxLen
  const skA = consonantSkeleton(na)
  const skB = consonantSkeleton(nb)
  const skSim = skA && skB ? 1 - levenshtein(skA, skB) / Math.max(skA.length, skB.length) : 0
  return Math.max(baseSim, skSim * 0.92)
}

export function loadAliases(aliasPath = ALIAS_FILE) {
  try {
    if (!existsSync(aliasPath)) return {}
    const parsed = JSON.parse(readFileSync(aliasPath, 'utf8'))
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

export function saveAliases(aliases, aliasPath = ALIAS_FILE) {
  try {
    mkdirSync(dirname(aliasPath), { recursive: true })
    writeFileSync(aliasPath, JSON.stringify(aliases, null, 2), 'utf8')
  } catch {
    // ignore disk errors
  }
}

export function setContactAlias(alias, contactId, fullName, aliasPath = ALIAS_FILE) {
  const key = normalizeText(alias)
  if (!key || !contactId) return loadAliases(aliasPath)
  const aliases = loadAliases(aliasPath)
  const canon = RELATION_CANONICAL.get(key)
  aliases[key] = { id: contactId, name: fullName, updatedAt: Date.now() }
  if (canon && canon !== key) {
    aliases[canon] = { id: contactId, name: fullName, updatedAt: Date.now() }
  }
  saveAliases(aliases, aliasPath)
  return aliases
}

export function deleteContactAlias(alias, aliasPath = ALIAS_FILE) {
  const key = normalizeText(alias)
  const aliases = loadAliases(aliasPath)
  delete aliases[key]
  const canon = RELATION_CANONICAL.get(key)
  if (canon) delete aliases[canon]
  saveAliases(aliases, aliasPath)
  return aliases
}

export function resetAllAliases(aliasPath = ALIAS_FILE) {
  saveAliases({}, aliasPath)
  return {}
}

function ensureHelperBinary() {
  if (process.platform !== 'darwin') {
    throw new Error('Contacts framework is only available on macOS.')
  }
  mkdirSync(BIN_DIR, { recursive: true })
  const needsBuild =
    !existsSync(HELPER_BIN) ||
    statSync(SWIFT_SRC).mtimeMs > statSync(HELPER_BIN).mtimeMs
  if (needsBuild) {
    execFileSync('swiftc', ['-O', SWIFT_SRC, '-o', HELPER_BIN], { timeout: 30_000 })
  }
  return HELPER_BIN
}

function runHelper(args) {
  return new Promise((resolve) => {
    try {
      const bin = ensureHelperBinary()
      execFile(bin, args, { timeout: 45_000, maxBuffer: 50 * 1024 * 1024 }, (err, stdout) => {
        if (err && !stdout) {
          resolve({ ok: false, status: 'error', message: err.message, contacts: [] })
          return
        }
        try {
          resolve(JSON.parse(stdout.trim()))
        } catch {
          resolve({ ok: false, status: 'error', message: 'Invalid output from Contacts helper.', contacts: [] })
        }
      })
    } catch (err) {
      resolve({ ok: false, status: 'error', message: err?.message ?? 'Failed to run Contacts helper.', contacts: [] })
    }
  })
}

const sharedCache = {
  list: null,
  at: 0,
  inflight: null,
}
const CACHE_TTL_MS = 300_000

export function createMacContactsStore(aliasPath = ALIAS_FILE) {
  const localCache =
    aliasPath === ALIAS_FILE
      ? sharedCache
      : { list: null, at: 0, inflight: null }
  const invalidate = () => {
    localCache.list = null
    localCache.at = 0
  }

  return {
    aliasPath,
    async getStatus() {
      return runHelper(['status'])
    },
    async listContacts() {
      if (localCache.list && Date.now() - localCache.at < CACHE_TTL_MS) {
        return localCache.list
      }
      if (localCache.list && !localCache.inflight) {
        // Stale-while-revalidate so voice queries never wait 24s.
        localCache.inflight = runHelper(['list']).then((res) => {
          if (res?.ok && Array.isArray(res.contacts)) {
            localCache.list = res
            localCache.at = Date.now()
          }
          localCache.inflight = null
          return res
        })
        return localCache.list
      }
      if (localCache.inflight) return localCache.inflight
      localCache.inflight = runHelper(['list']).then((res) => {
        if (res?.ok && Array.isArray(res.contacts)) {
          localCache.list = res
          localCache.at = Date.now()
        }
        localCache.inflight = null
        return res
      })
      return localCache.inflight
    },
    async addContact({ name, phone, email }) {
      invalidate()
      return runHelper(['add', name, phone ?? '', email ?? ''])
    },
    async updateContactPhone({ id, phone }) {
      invalidate()
      return runHelper(['update-phone', id, phone])
    },
    async deleteContact({ id }) {
      invalidate()
      return runHelper(['delete', id])
    },
    async copyText(text) {
      execFileSync('pbcopy', [], { input: String(text) })
    },
    async openUrl(url) {
      execFile('open', [url], () => {})
    },
    async openContactsApp(query) {
      if (query) {
        execFile('open', ['addressbook://'], () => {})
      } else {
        execFile('open', ['-a', 'Contacts'], () => {})
      }
    },
    isWhatsAppInstalled() {
      return existsSync('/Applications/WhatsApp.app')
    },
  }
}

export function searchContacts(contacts, query, aliases = {}) {
  const qNorm = normalizeText(query)
  if (!qNorm) return { exact: null, matches: [], ambiguous: false, closest: [] }

  const qDigits = query.replace(/\D/g, '')
  const qCanon = RELATION_CANONICAL.get(qNorm) ?? qNorm
  const synonyms = RELATION_SYNONYMS[qCanon] ?? [qNorm]

  // 1. Check learned alias first
  const learned = aliases[qNorm] ?? aliases[qCanon]
  if (learned?.id) {
    const found = contacts.find((c) => c.id === learned.id)
    if (found) {
      return { exact: found, matches: [found], ambiguous: false, closest: [found], matchedVia: 'alias' }
    }
  }

  // 2. Check "me" contact relations (e.g. me.relations has mother -> "Lakshmi")
  const me = contacts.find((c) => c.isMe)
  const meRelationTargets = new Set()
  if (me?.relations?.length) {
    for (const rel of me.relations) {
      const rl = normalizeText(rel.label)
      if (synonyms.some((syn) => rl.includes(syn) || syn.includes(rl))) {
        meRelationTargets.add(normalizeText(rel.value))
      }
    }
  }

  const scored = []
  for (const c of contacts) {
    if (c.isMe && qNorm !== 'me' && qNorm !== 'my card') continue
    let score = 0
    let matchedVia = ''

    const full = normalizeText(c.fullName)
    const given = normalizeText(c.givenName)
    const family = normalizeText(c.familyName)
    const nick = normalizeText(c.nickname)
    const org = normalizeText(c.organization)

    // Exact or synonym match on name / nickname
    if (full === qNorm || nick === qNorm || given === qNorm) {
      score = Math.max(score, 0.99)
      matchedVia = nick === qNorm ? 'nickname' : 'name'
    } else if (synonyms.some((s) => full === s || nick === s || given === s)) {
      score = Math.max(score, 0.95)
      matchedVia = 'alias-name'
    }

    // Me-card relation target match
    if (meRelationTargets.size > 0 && full && meRelationTargets.has(full)) {
      score = Math.max(score, 0.96)
      matchedVia = 'me-relation'
    }

    // Contact's own relations label match
    if (c.relations?.length) {
      for (const rel of c.relations) {
        const rl = normalizeText(rel.label)
        if (synonyms.some((s) => rl === s || rl.includes(s))) {
          score = Math.max(score, 0.9)
          matchedVia = 'relation'
        }
      }
    }

    // Partial phone digits
    if (qDigits.length >= 4 && c.phones?.some((p) => p.value.replace(/\D/g, '').includes(qDigits))) {
      score = Math.max(score, 0.93)
      matchedVia = 'phone'
    }

    // Substring / word / fuzzy name & organization match
    const nameParts = [full, given, family, nick, org].filter(Boolean)
    for (const part of nameParts) {
      if (part.split(' ').some((w) => w === qNorm)) {
        score = Math.max(score, 0.91)
        matchedVia = matchedVia || 'word'
      } else {
        const sim = fuzzyRatio(qNorm, part)
        if (sim > score) {
          score = sim
          matchedVia = matchedVia || 'fuzzy'
        }
      }
    }

    // Note keyword match (lower priority)
    if (c.note && synonyms.some((s) => normalizeText(c.note).includes(s))) {
      score = Math.max(score, 0.72)
      matchedVia = matchedVia || 'note'
    }

    if (score >= 0.52) {
      scored.push({ contact: c, score, matchedVia })
    }
  }

  scored.sort((a, b) => b.score - a.score)
  const strong = scored.filter((s) => s.score >= 0.74)

  if (strong.length === 1 && (strong[0].score >= 0.85 || scored.length === 1 || strong[0].score - (scored[1]?.score ?? 0) >= 0.14)) {
    return {
      exact: strong[0].contact,
      matches: [strong[0].contact],
      ambiguous: false,
      closest: scored.slice(0, 3).map((s) => s.contact),
      matchedVia: strong[0].matchedVia,
    }
  }

  if (strong.length > 1) {
    return {
      exact: null,
      matches: strong.slice(0, 5).map((s) => s.contact),
      ambiguous: true,
      closest: strong.slice(0, 5).map((s) => s.contact),
      matchedVia: 'multiple',
    }
  }

  return {
    exact: null,
    matches: [],
    ambiguous: false,
    closest: scored.slice(0, 3).map((s) => s.contact),
    matchedVia: 'none',
  }
}

export function formatContactCardPayload(contact, { whatsappInstalled = false, revealNotes = false, maskNumbers = false } = {}) {
  const phones = (contact.phones ?? []).map((p, idx) => ({
    label: p.label || (idx === 0 ? 'mobile' : 'other'),
    value: p.value,
    masked: redactPhone(p.value),
  }))
  const primaryPhone = phones[0]?.value ?? ''
  const cleanDigits = primaryPhone.replace(/[^\d+]/g, '')
  const waDigits = primaryPhone.replace(/\D/g, '')

  return {
    id: contact.id,
    fullName: contact.fullName || contact.nickname || contact.organization || 'Unknown',
    nickname: contact.nickname || undefined,
    relationship: contact.relations?.[0]?.label || undefined,
    organization: contact.organization || undefined,
    jobTitle: contact.jobTitle || undefined,
    photoUrl: contact.thumbnailBase64 || undefined,
    primaryPhone: primaryPhone || undefined,
    phones,
    emails: contact.emails ?? [],
    birthday: contact.birthday || undefined,
    birthdayDaysUntil: contact.birthdayDaysUntil ?? undefined,
    addresses: (contact.addresses ?? []).map((a) => ({
      ...a,
      mapsUrl: `https://maps.apple.com/?q=${encodeURIComponent(a.formatted)}`,
    })),
    note: revealNotes ? contact.note || undefined : undefined,
    hasNote: Boolean(contact.note),
    maskNumbers,
    actions: {
      callUrl: cleanDigits ? `facetime-audio://${cleanDigits}` : undefined,
      facetimeUrl: cleanDigits ? `facetime://${cleanDigits}` : undefined,
      messageUrl: cleanDigits ? `imessage://${cleanDigits}` : undefined,
      whatsappUrl: whatsappInstalled && waDigits ? `whatsapp://send?phone=${waDigits}` : undefined,
      emailUrl: contact.emails?.[0]?.value ? `mailto:${contact.emails[0].value}` : undefined,
      contactsUrl: `addressbook://${contact.id}`,
    },
  }
}

function buildSingleContactCard(contact, requestId, opts = {}) {
  const payload = formatContactCardPayload(contact, opts)
  const facts = []
  if (payload.primaryPhone) facts.push({ label: payload.phones[0]?.label ?? 'Phone', value: payload.primaryPhone })
  if (payload.emails[0]) facts.push({ label: 'Email', value: payload.emails[0].value })
  if (payload.birthday) {
    const bVal =
      typeof payload.birthdayDaysUntil === 'number'
        ? payload.birthdayDaysUntil === 0
          ? `${payload.birthday} (today!)`
          : `${payload.birthday} (in ${payload.birthdayDaysUntil} days)`
        : payload.birthday
    facts.push({ label: 'Birthday', value: bVal })
  }

  return {
    requestId,
    cardType: 'person',
    visualType: 'contact',
    title: payload.fullName,
    subtitle: payload.relationship || payload.organization || 'macOS Contacts',
    contact: payload,
    facts,
    sources: [{ name: 'macOS Contacts (Local)', url: `addressbook://${contact.id}` }],
    confidence: 1,
    followUps: ['Copy number', 'Read it out', 'Call', 'Message'],
  }
}

function buildChoiceContactCard(matches, query, requestId, opts = {}) {
  const list = matches.slice(0, 5).map((c) => formatContactCardPayload(c, opts))
  return {
    requestId,
    cardType: 'person',
    visualType: 'contact_list',
    title: `Matches for "${query}"`,
    subtitle: 'Select a contact',
    contactsList: list,
    facts: list.map((c, i) => ({
      label: `${i + 1}. ${c.fullName}`,
      value: c.primaryPhone ? redactPhone(c.primaryPhone) : c.emails[0]?.value ?? 'No number',
    })),
    clarifications: list.map((c, i) => ({
      label: `${i + 1}. ${c.fullName}`,
      query: `select contact ${i + 1}`,
    })),
    sources: [{ name: 'macOS Contacts (Local)', url: 'addressbook://' }],
    confidence: 0.7,
  }
}

/**
 * Parse natural English + Tanglish contact commands.
 * Returns null if the utterance is not a contacts intent.
 */
export function parseContactsCommand(text, hasActiveContact = false) {
  const raw = String(text ?? '').trim()
  if (!raw) return null
  const lower = raw.toLowerCase()

  // Follow-ups on currently displayed contact
  if (hasActiveContact) {
    if (/^(?:copy(?:\s+(?:the\s+)?(?:number|phone|contact))?|number\s+copy\s+chey)[.!?]*$/i.test(lower)) {
      return { kind: 'copy_number' }
    }
    if (/^(?:copy\s+(?:the\s+)?email)[.!?]*$/i.test(lower)) {
      return { kind: 'copy_email' }
    }
    if (/^(?:read\s+(?:it|the\s+number|number)\s*(?:out|aloud)?|say\s+(?:the\s+)?number|number\s+cheppu)[.!?]*$/i.test(lower)) {
      return { kind: 'read_number' }
    }
    if (/^(?:show\s+notes?|notes?)[.!?]*$/i.test(lower)) {
      return { kind: 'show_notes' }
    }
    if (/^(?:call\s+(?:her|him|them)|call)[.!?]*$/i.test(lower)) {
      return { kind: 'call', target: null, video: false }
    }
    if (/^(?:facetime\s+(?:her|him|them)?|video\s+call(?:\s+(?:her|him|them))?)[.!?]*$/i.test(lower)) {
      return { kind: 'call', target: null, video: true }
    }
    const msgActive = raw.match(/^(?:message|text|imessage|whatsapp)\s+(?:her|him|them)(?:\s+(?:saying|that|:)\s+(.+))?$/i)
    if (msgActive) {
      return {
        kind: 'message',
        target: null,
        channel: /whatsapp/i.test(raw) ? 'whatsapp' : 'imessage',
        body: msgActive[1]?.trim() ?? '',
      }
    }
    if (/^(?:open\s+in\s+contacts)[.!?]*$/i.test(lower)) {
      return { kind: 'open_contacts_app' }
    }
  }

  // Teach alias: "Mom is Lakshmi" / "remember Mom = Lakshmi"
  const teachMatch = raw.match(/^(?:remember\s+)?(mom|amma|dad|nanna|anna|akka|brother|sister|wife|husband)\s*(?:=|is)\s+(.+?)[.!?]*$/i)
  if (teachMatch) {
    return { kind: 'teach_alias', alias: teachMatch[1].trim(), target: teachMatch[2].trim() }
  }

  // Reset alias
  const resetAliasMatch = raw.match(/^(?:reset|forget|clear)\s+(?:contact\s+)?alias(?:es)?(?:\s+for\s+(.+))?[.!?]*$/i)
  if (resetAliasMatch) {
    return { kind: 'reset_alias', alias: resetAliasMatch[1]?.trim() ?? null }
  }

  // Add contact: "add contact Ravi +91 9876543210"
  const addMatch = raw.match(/^(?:add|save|create)\s+(?:new\s+)?contact\s+([a-zA-Z][a-zA-Z\s.'-]{1,40}?)\s+(\+?[\d\s()-]{6,20})[.!?]*$/i)
  if (addMatch) {
    return { kind: 'add_contact', name: addMatch[1].trim(), phone: addMatch[2].trim() }
  }

  // Edit contact: "edit Mom number to +91..." / "update Ravi phone to ..."
  const editMatch = raw.match(/^(?:edit|update|change)\s+(.+?)'?s?\s+(?:phone\s+)?number\s+(?:to|as)\s+(\+?[\d\s()-]{6,20})[.!?]*$/i)
  if (editMatch) {
    return { kind: 'edit_contact', target: editMatch[1].trim(), phone: editMatch[2].trim() }
  }

  // Delete contact: "delete contact Ravi"
  const delMatch = raw.match(/^(?:delete|remove)\s+contact\s+(.+?)[.!?]*$/i)
  if (delMatch) {
    return { kind: 'delete_contact', target: delMatch[1].trim() }
  }

  // Tanglish call: "Thanuj ki call chey" / "Amma ki facetime chey"
  const tanglishCall = raw.match(/^(.+?)\s+ki\s+(?:(video|facetime)\s+)?call\s+chey[.!?]*$/i)
  if (tanglishCall) {
    return { kind: 'call', target: tanglishCall[1].trim(), video: Boolean(tanglishCall[2]) }
  }

  // Tanglish message: "Anna ki message chey ..." / "Thanuj ki whatsapp chey ..."
  const tanglishMsg = raw.match(/^(.+?)\s+ki\s+(message|text|whatsapp)\s+chey(?:\s+(.+))?[.!?]*$/i)
  if (tanglishMsg) {
    return {
      kind: 'message',
      target: tanglishMsg[1].trim(),
      channel: /whatsapp/i.test(tanglishMsg[2]) ? 'whatsapp' : 'imessage',
      body: tanglishMsg[3]?.trim() ?? '',
    }
  }

  // English call / facetime
  const callMatch = raw.match(/^(?:please\s+)?(?:(facetime|video\s+call)|call)\s+(.+?)[.!?]*$/i)
  if (callMatch && !/\b(?:api|function|tool|me\s+maybe)\b/i.test(lower)) {
    return { kind: 'call', target: callMatch[2].trim(), video: Boolean(callMatch[1]) }
  }

  // English message / whatsapp / email
  const msgMatch = raw.match(/^(?:send\s+(?:a\s+)?)?(message|text|imessage|whatsapp|email)\s+(?:to\s+)?(.+?)(?:\s+(?:saying|that|:)\s+(.+))?[.!?]*$/i)
  if (msgMatch) {
    const ch = msgMatch[1].toLowerCase()
    if (ch === 'email') {
      return { kind: 'email', target: msgMatch[2].trim(), body: msgMatch[3]?.trim() ?? '' }
    }
    return {
      kind: 'message',
      target: msgMatch[2].trim(),
      channel: ch === 'whatsapp' ? 'whatsapp' : 'imessage',
      body: msgMatch[3]?.trim() ?? '',
    }
  }

  // Tanglish lookup: "Amma number chupinchu", "Mom phone number cheppu", "Nanna contact chupinchu"
  const tanglishLookup = raw.match(/^(.+?)(?:'s)?\s+(?:phone\s+)?(?:number|contact|details)\s+(?:chupinchu|cheppu|ivvu|show)[.!?]*$/i)
  if (tanglishLookup) {
    return { kind: 'lookup', query: tanglishLookup[1].trim() }
  }

  // English lookup: "show me Mom's phone number", "what is Thanuj's number", "find Akhil in contacts"
  const lookupPatterns = [
    /^(?:hey\s+jarvis,?\s*)?(?:show\s+(?:me\s+)?|get\s+(?:me\s+)?|find\s+|what(?:'s|\s+is)\s+|look\s*up\s+)(.+?)(?:'s|’s)\s+(?:phone\s+)?(?:number|contact|email|birthday|address|details)[.?]*$/i,
    /^(?:hey\s+jarvis,?\s*)?(?:show\s+(?:me\s+)?|find\s+|look\s*up\s+)(.+?)\s+(?:in\s+)?contacts[.?]*$/i,
    /^(?:hey\s+jarvis,?\s*)?(?:show\s+(?:me\s+)?|get\s+(?:me\s+)?)(?:contact\s+(?:for\s+)?)(.+?)[.?]*$/i,
  ]
  for (const re of lookupPatterns) {
    const m = raw.match(re)
    if (m && m[1]?.trim()) {
      return { kind: 'lookup', query: m[1].trim() }
    }
  }

  return null
}

/**
 * Resolve pending confirmation for Contacts (disambiguation, call, message, email, add, edit, 2-step delete).
 */
export async function resolvePendingContactsConfirm(text, sessionCtx, requestId, store = createMacContactsStore()) {
  const pending = sessionCtx.pendingContactsConfirm
  if (!pending) return null
  if (Date.now() > pending.expiresAt) {
    sessionCtx.pendingContactsConfirm = null
    return null
  }

  const raw = String(text ?? '').trim()
  const lower = raw.toLowerCase()

  if (/^(?:cancel|no|nope|never\s*mind|stop|abort|vaddu|oddu)[.!?]*$/i.test(raw)) {
    sessionCtx.pendingContactsConfirm = null
    return { answer: 'Cancelled, sir. No action was taken.', card: null }
  }

  if (pending.kind === 'disambiguate') {
    const choices = pending.choices
    let idx = -1
    if (/\b(?:1|1st|first|one)\b/i.test(lower)) idx = 0
    else if (/\b(?:2|2nd|second|two)\b/i.test(lower)) idx = 1
    else if (/\b(?:3|3rd|third|three)\b/i.test(lower)) idx = 2
    else if (/\b(?:4|4th|fourth|four)\b/i.test(lower)) idx = 3
    else if (/\b(?:5|5th|fifth|five)\b/i.test(lower)) idx = 4
    else {
      idx = choices.findIndex((c) => lower.includes(normalizeText(c.fullName)))
    }

    if (idx < 0 || idx >= choices.length) {
      return {
        answer: `Please say 1 to ${choices.length}, or say cancel, sir.`,
        card: buildChoiceContactCard(choices, pending.query, requestId, {
          whatsappInstalled: store.isWhatsAppInstalled(),
        }),
      }
    }

    const picked = choices[idx]
    sessionCtx.pendingContactsConfirm = null
    sessionCtx.activeContact = picked
    setContactAlias(pending.query, picked.id, picked.fullName, store.aliasPath)

    // If disambiguated for a follow-up action (e.g. call / message), chain into that confirm
    if (pending.nextAction) {
      return initiateContactAction(pending.nextAction, picked, sessionCtx, requestId, store)
    }

    return {
      answer: `Here's ${picked.fullName}'s contact, sir. I'll remember that for "${pending.query}".`,
      card: buildSingleContactCard(picked, requestId, {
        whatsappInstalled: store.isWhatsAppInstalled(),
      }),
    }
  }

  const isYes = /^(?:yes|yeah|yep|confirm|proceed|ok|okay|do\s+it|call|send|save|delete|avunu|chey)[.!?]*$/i.test(raw)
  if (!isYes) {
    sessionCtx.pendingContactsConfirm = null
    return { answer: 'Cancelled, sir.', card: null }
  }

  if (pending.kind === 'call') {
    sessionCtx.pendingContactsConfirm = null
    const url = pending.video ? `facetime://${pending.cleanDigits}` : `facetime-audio://${pending.cleanDigits}`
    await store.openUrl(url)
    return {
      answer: `${pending.video ? 'Starting FaceTime with' : 'Calling'} ${pending.contact.fullName}, sir.`,
      card: buildSingleContactCard(pending.contact, requestId, { whatsappInstalled: store.isWhatsAppInstalled() }),
    }
  }

  if (pending.kind === 'message') {
    sessionCtx.pendingContactsConfirm = null
    const url =
      pending.channel === 'whatsapp'
        ? `whatsapp://send?phone=${pending.cleanDigits.replace(/\D/g, '')}${pending.body ? `&text=${encodeURIComponent(pending.body)}` : ''}`
        : `imessage://${pending.cleanDigits}${pending.body ? `&body=${encodeURIComponent(pending.body)}` : ''}`
    await store.openUrl(url)
    return {
      answer: `Opening ${pending.channel === 'whatsapp' ? 'WhatsApp' : 'Messages'} for ${pending.contact.fullName}, sir.`,
      card: buildSingleContactCard(pending.contact, requestId, { whatsappInstalled: store.isWhatsAppInstalled() }),
    }
  }

  if (pending.kind === 'email') {
    sessionCtx.pendingContactsConfirm = null
    const url = `mailto:${pending.email}${pending.body ? `?body=${encodeURIComponent(pending.body)}` : ''}`
    await store.openUrl(url)
    return {
      answer: `Opening Mail to ${pending.contact.fullName}, sir.`,
      card: buildSingleContactCard(pending.contact, requestId, { whatsappInstalled: store.isWhatsAppInstalled() }),
    }
  }

  if (pending.kind === 'add') {
    sessionCtx.pendingContactsConfirm = null
    const res = await store.addContact({ name: pending.name, phone: pending.phone })
    if (!res.ok) return { answer: `Couldn't save contact: ${res.message ?? 'unknown error'}`, card: null }
    return { answer: `Saved ${pending.name} to Contacts, sir.`, card: null }
  }

  if (pending.kind === 'edit') {
    sessionCtx.pendingContactsConfirm = null
    const res = await store.updateContactPhone({ id: pending.contact.id, phone: pending.phone })
    if (!res.ok) return { answer: `Couldn't update contact: ${res.message ?? 'unknown error'}`, card: null }
    return { answer: `Updated ${pending.contact.fullName}'s number, sir.`, card: null }
  }

  if (pending.kind === 'delete') {
    if (pending.step === 1) {
      sessionCtx.pendingContactsConfirm = {
        ...pending,
        step: 2,
        expiresAt: Date.now() + CONFIRM_TTL_MS,
      }
      return {
        answer: `Second confirmation required: permanently delete ${pending.contact.fullName} from your Contacts, sir?`,
        card: null,
      }
    }
    sessionCtx.pendingContactsConfirm = null
    const res = await store.deleteContact({ id: pending.contact.id })
    if (!res.ok) return { answer: `Couldn't delete contact: ${res.message ?? 'unknown error'}`, card: null }
    if (sessionCtx.activeContact?.id === pending.contact.id) sessionCtx.activeContact = null
    return { answer: `Deleted ${pending.contact.fullName} from Contacts, sir.`, card: null }
  }

  sessionCtx.pendingContactsConfirm = null
  return null
}

function initiateContactAction(cmd, contact, sessionCtx, requestId, store) {
  const waInstalled = store.isWhatsAppInstalled()
  const card = buildSingleContactCard(contact, requestId, { whatsappInstalled: waInstalled })
  const primaryPhone = contact.phones?.[0]?.value ?? ''
  const cleanDigits = primaryPhone.replace(/[^\d+]/g, '')

  if (cmd.kind === 'call') {
    if (!cleanDigits) {
      return { answer: `${contact.fullName} has no phone number saved, sir.`, card }
    }
    sessionCtx.pendingContactsConfirm = {
      kind: 'call',
      contact,
      cleanDigits,
      video: Boolean(cmd.video),
      expiresAt: Date.now() + CONFIRM_TTL_MS,
    }
    return {
      answer: `${cmd.video ? 'FaceTime' : 'Call'} ${contact.fullName} at ${primaryPhone}? Please confirm, sir.`,
      card,
    }
  }

  if (cmd.kind === 'message') {
    if (!cleanDigits) {
      return { answer: `${contact.fullName} has no phone number saved, sir.`, card }
    }
    if (cmd.channel === 'whatsapp' && !waInstalled) {
      return { answer: 'WhatsApp is not installed on this Mac, sir.', card }
    }
    sessionCtx.pendingContactsConfirm = {
      kind: 'message',
      contact,
      cleanDigits,
      channel: cmd.channel,
      body: cmd.body ?? '',
      expiresAt: Date.now() + CONFIRM_TTL_MS,
    }
    const bodyPart = cmd.body ? ` saying "${cmd.body}"` : ''
    return {
      answer: `Send ${cmd.channel === 'whatsapp' ? 'WhatsApp' : 'iMessage'} to ${contact.fullName} (${primaryPhone})${bodyPart}? Please confirm, sir.`,
      card,
    }
  }

  if (cmd.kind === 'email') {
    const email = contact.emails?.[0]?.value ?? ''
    if (!email) {
      return { answer: `${contact.fullName} has no email address saved, sir.`, card }
    }
    sessionCtx.pendingContactsConfirm = {
      kind: 'email',
      contact,
      email,
      body: cmd.body ?? '',
      expiresAt: Date.now() + CONFIRM_TTL_MS,
    }
    return {
      answer: `Send email to ${contact.fullName} (${email})? Please confirm, sir.`,
      card,
    }
  }

  if (cmd.kind === 'edit_contact') {
    sessionCtx.pendingContactsConfirm = {
      kind: 'edit',
      contact,
      phone: cmd.phone,
      expiresAt: Date.now() + CONFIRM_TTL_MS,
    }
    return {
      answer: `Confirm updating ${contact.fullName}'s number to ${cmd.phone}, sir?`,
      card,
    }
  }

  if (cmd.kind === 'delete_contact') {
    sessionCtx.pendingContactsConfirm = {
      kind: 'delete',
      step: 1,
      contact,
      expiresAt: Date.now() + CONFIRM_TTL_MS,
    }
    return {
      answer: `Confirm deleting ${contact.fullName} from Contacts, sir?`,
      card,
    }
  }

  return { answer: `Here's ${contact.fullName}'s contact, sir.`, card }
}

/**
 * Execute a parsed contacts command locally without sending contact data to any cloud LLM.
 */
export async function runContactsCommand(cmd, sessionCtx, requestId = 'contact', store = createMacContactsStore()) {
  if (!cmd) return null

  const active = sessionCtx.activeContact ?? null
  const waInstalled = store.isWhatsAppInstalled()

  // Follow-ups on active contact that don't need a full reload
  if (active && cmd.kind === 'copy_number') {
    const num = active.phones?.[0]?.value
    if (!num) return { answer: `${active.fullName} has no phone number to copy, sir.`, card: null }
    await store.copyText(num)
    return {
      answer: `Copied ${active.fullName}'s number to your clipboard, sir.`,
      card: buildSingleContactCard(active, requestId, { whatsappInstalled: waInstalled }),
    }
  }

  if (active && cmd.kind === 'copy_email') {
    const email = active.emails?.[0]?.value
    if (!email) return { answer: `${active.fullName} has no email address to copy, sir.`, card: null }
    await store.copyText(email)
    return {
      answer: `Copied ${active.fullName}'s email to your clipboard, sir.`,
      card: buildSingleContactCard(active, requestId, { whatsappInstalled: waInstalled }),
    }
  }

  if (active && cmd.kind === 'read_number') {
    const num = active.phones?.[0]?.value
    if (!num) return { answer: `${active.fullName} has no phone number saved, sir.`, card: null }
    return {
      answer: `The number for ${active.fullName} is ${num}, sir.`,
      card: buildSingleContactCard(active, requestId, { whatsappInstalled: waInstalled }),
    }
  }

  if (active && cmd.kind === 'show_notes') {
    if (!active.note) return { answer: `${active.fullName} has no notes saved, sir.`, card: null }
    return {
      answer: `Notes for ${active.fullName}: ${active.note}`,
      card: buildSingleContactCard(active, requestId, { whatsappInstalled: waInstalled, revealNotes: true }),
    }
  }

  if (active && cmd.kind === 'open_contacts_app') {
    await store.openContactsApp(active.fullName)
    return { answer: `Opening ${active.fullName} in Contacts, sir.`, card: null }
  }

  if (cmd.kind === 'reset_alias') {
    if (cmd.alias) {
      deleteContactAlias(cmd.alias, store.aliasPath)
      return { answer: `Cleared the alias for "${cmd.alias}", sir.`, card: null }
    }
    resetAllAliases(store.aliasPath)
    return { answer: 'Cleared all saved contact aliases, sir.', card: null }
  }

  if (cmd.kind === 'add_contact') {
    const spacedDigits = cmd.phone.replace(/\s+/g, ' ')
    sessionCtx.pendingContactsConfirm = {
      kind: 'add',
      name: cmd.name,
      phone: cmd.phone,
      expiresAt: Date.now() + CONFIRM_TTL_MS,
    }
    return {
      answer: `Confirm saving new contact ${cmd.name} with number ${spacedDigits}, sir?`,
      card: null,
    }
  }

  // Load contacts from CNContactStore
  const res = await store.listContacts()
  if (!res.ok) {
    const msg =
      res.status === 'denied' || res.status === 'restricted'
        ? 'Contacts access is turned off in macOS Privacy & Security settings, sir. Enable it for JARVIS when you want to use Contacts.'
        : res.message || 'Unable to access macOS Contacts, sir.'
    return {
      answer: msg,
      card: {
        requestId,
        cardType: 'person',
        visualType: 'none',
        title: 'Contacts Permission Required',
        subtitle: 'macOS Privacy & Security',
        facts: [{ label: 'Status', value: res.status }],
        summary: msg,
        sources: [{ name: 'macOS Contacts', url: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Contacts' }],
        confidence: 1,
      },
    }
  }

  const contacts = res.contacts ?? []
  const aliases = loadAliases(store.aliasPath)

  if (cmd.kind === 'teach_alias') {
    const found = searchContacts(contacts, cmd.target, aliases)
    if (!found.exact) {
      return { answer: `I couldn't find "${cmd.target}" in your contacts to link as ${cmd.alias}, sir.`, card: null }
    }
    setContactAlias(cmd.alias, found.exact.id, found.exact.fullName, store.aliasPath)
    sessionCtx.activeContact = found.exact
    return {
      answer: `Got it, sir. I'll remember ${found.exact.fullName} as ${cmd.alias}.`,
      card: buildSingleContactCard(found.exact, requestId, { whatsappInstalled: waInstalled }),
    }
  }

  // Action on active contact with target === null
  if (!cmd.target && active && ['call', 'message', 'email'].includes(cmd.kind)) {
    return initiateContactAction(cmd, active, sessionCtx, requestId, store)
  }

  const query = cmd.query ?? cmd.target ?? ''
  const result = searchContacts(contacts, query, aliases)

  if (result.ambiguous && result.matches.length > 1) {
    sessionCtx.pendingContactsConfirm = {
      kind: 'disambiguate',
      query,
      choices: result.matches,
      nextAction: cmd.kind !== 'lookup' ? cmd : null,
      expiresAt: Date.now() + CONFIRM_TTL_MS,
    }
    const topTwo = result.matches.slice(0, 2).map((c, i) => `${i + 1}: ${c.fullName}`).join(' or ')
    return {
      answer: `I found ${result.matches.length} possible matches for ${query}, sir — ${topTwo}. Which one?`,
      card: buildChoiceContactCard(result.matches, query, requestId, { whatsappInstalled: waInstalled }),
    }
  }

  if (!result.exact) {
    const closestNames = result.closest.map((c) => c.fullName).filter(Boolean)
    const closestText = closestNames.length ? ` Closest matches: ${closestNames.join(', ')}.` : ''
    const answer = `I couldn't find ${query} in your contacts, sir.${closestText} Would you like me to open Contacts search?`
    return {
      answer,
      card: {
        requestId,
        cardType: 'person',
        visualType: 'none',
        title: `Not Found: ${query}`,
        subtitle: 'macOS Contacts',
        facts: closestNames.map((n, i) => ({ label: `Closest ${i + 1}`, value: n })),
        summary: answer,
        followUps: ['Open in Contacts', ...closestNames.slice(0, 2).map((n) => `Show ${n}'s number`)],
        sources: [{ name: 'macOS Contacts (Local)', url: 'addressbook://' }],
        confidence: 0,
      },
    }
  }

  const contact = result.exact
  sessionCtx.activeContact = contact

  if (['call', 'message', 'email', 'edit_contact', 'delete_contact'].includes(cmd.kind)) {
    return initiateContactAction(cmd, contact, sessionCtx, requestId, store)
  }

  // Default lookup: show card + say name only (privacy: never read phone digits aloud unless asked)
  return {
    answer: `Here's ${contact.fullName}'s contact, sir.`,
    card: buildSingleContactCard(contact, requestId, { whatsappInstalled: waInstalled }),
  }
}
