import { execFile, execFileSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, extname, join } from 'node:path'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

function getHome() {
  return process.env.JARVIS_MAC_HOME || homedir()
}

function getTrashDir() {
  return process.env.JARVIS_MAC_TRASH || join(getHome(), '.Trash')
}

function getIndexPath() {
  return (
    process.env.JARVIS_MAC_INDEX_PATH ||
    join(getHome(), '.jarvis', 'mac_index.json')
  )
}

function getKnownDirs() {
  const HOME = getHome()
  return {
    desktop: join(HOME, 'Desktop'),
    documents: join(HOME, 'Documents'),
    downloads: join(HOME, 'Downloads'),
    pictures: join(HOME, 'Pictures'),
    movies: join(HOME, 'Movies'),
    music: join(HOME, 'Music'),
    home: HOME,
    applications: '/Applications',
  }
}

const APP_ALIASES = {
  'vs code': 'Visual Studio Code',
  vscode: 'Visual Studio Code',
  code: 'Visual Studio Code',
  chrome: 'Google Chrome',
  'google chrome': 'Google Chrome',
  iterm: 'iTerm',
  whatsapp: 'WhatsApp',
}

const EXCLUDED_SEGMENTS = new Set([
  'Library',
  'node_modules',
  '.git',
  '.Trash',
  '.cache',
  '.npm',
  '.venv',
  'venv',
  '__pycache__',
  '.ssh',
  '.gnupg',
  'Keychain',
  'Keychains',
  'Passwords',
])

function isExcludedPath(p) {
  return p.split('/').some((seg) => EXCLUDED_SEGMENTS.has(seg))
}

function shortPath(p) {
  const HOME = getHome()
  return p.startsWith(HOME) ? `~${p.slice(HOME.length)}` : p
}

function formatSize(bytes, isDir) {
  if (isDir) return 'Folder'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`
}

function formatModified(mtimeMs) {
  const diffMs = Date.now() - mtimeMs
  const mins = Math.floor(diffMs / 60_000)
  if (mins < 60) return mins <= 1 ? 'just now' : `${mins}m ago`
  const hrs = Math.floor(mins / 60)
  if (hrs < 24) return `${hrs}h ago`
  const days = Math.floor(hrs / 24)
  if (days === 1) return 'yesterday'
  if (days < 14) return `${days}d ago`
  return new Date(mtimeMs).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
  })
}

function cleanTarget(raw) {
  return raw
    .replace(/\b(?:in|on|from)\s+(?:my\s+)?mac(?:book)?\b/gi, '')
    .replace(/\b(?:folder|directory|dir|file|document|app|application)\b/gi, '')
    .replace(/^(?:the|my|a|an)\s+/i, '')
    .replace(/[.!?]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

// ---------------------------------------------------------------------------
// Local Mac Knowledge Index (metadata-only, lightweight for M1 8GB)
// ---------------------------------------------------------------------------

function loadIndex() {
  const p = getIndexPath()
  try {
    if (existsSync(p)) {
      const parsed = JSON.parse(readFileSync(p, 'utf8'))
      return {
        aliases: parsed.aliases ?? {},
        recents: Array.isArray(parsed.recents) ? parsed.recents : [],
        entries: Array.isArray(parsed.entries) ? parsed.entries : [],
        contacts: Array.isArray(parsed.contacts) ? parsed.contacts : [],
        updatedAt: parsed.updatedAt ?? 0,
      }
    }
  } catch {
    /* corrupt index -> rebuild cleanly */
  }
  return { aliases: {}, recents: [], entries: [], contacts: [], updatedAt: 0 }
}

function saveIndex(idx) {
  const p = getIndexPath()
  try {
    mkdirSync(dirname(p), { recursive: true })
    writeFileSync(p, JSON.stringify(idx, null, 2))
  } catch {
    /* ignore write errors */
  }
}

export function learnAlias(query, fullPath) {
  const norm = cleanTarget(query).toLowerCase()
  if (!norm) return
  const idx = loadIndex()
  idx.aliases[norm] = fullPath
  saveIndex(idx)
}

export function resetAliases() {
  const idx = loadIndex()
  idx.aliases = {}
  saveIndex(idx)
}

function recordRecent(entry) {
  const idx = loadIndex()
  const filtered = idx.recents.filter((r) => r.path !== entry.path)
  filtered.unshift({
    name: entry.name,
    path: entry.path,
    isDir: entry.isDir,
    openedAt: Date.now(),
  })
  idx.recents = filtered.slice(0, 25)
  saveIndex(idx)
}

/**
 * Refresh the shallow metadata index (Desktop, Documents, Downloads) if stale (>60s).
 * Scans max depth 2 so CPU & memory stay tiny on M1 8GB.
 */
export function refreshMacIndex(force = false) {
  const idx = loadIndex()
  if (!force && Date.now() - idx.updatedAt < 60_000 && idx.entries.length > 0) {
    return idx
  }
  const dirs = getKnownDirs()
  const roots = [dirs.desktop, dirs.documents, dirs.downloads]
  const entries = []

  const scanDir = (dir, depth) => {
    if (depth > 2) return
    let items
    try {
      items = readdirSync(dir)
    } catch {
      return
    }
    for (const entry of items) {
      if (entry.startsWith('.') || EXCLUDED_SEGMENTS.has(entry)) continue
      const full = join(dir, entry)
      if (isExcludedPath(full)) continue
      let st
      try {
        st = statSync(full)
      } catch {
        continue
      }
      const isDir = st.isDirectory()
      entries.push({
        name: entry,
        path: full,
        isDir,
        size: st.size,
        mtimeMs: st.mtimeMs,
        parent: basename(dir),
      })
      if (isDir && depth < 2) {
        scanDir(full, depth + 1)
      }
    }
  }

  for (const r of roots) {
    scanDir(r, 1)
  }

  idx.entries = entries
  idx.contacts = loadAllContactsFromAddressBook()
  idx.updatedAt = Date.now()
  saveIndex(idx)
  return idx
}

// ---------------------------------------------------------------------------
// Intent parser (English + Tanglish)
// ---------------------------------------------------------------------------

/**
 * Detect whether a user utterance is a local Mac find/open/delete/system request.
 * Returns null if it should be handled by general Q&A / web / agent.
 */
export function parseMacAction(text) {
  const raw = String(text ?? '').trim()
  if (!raw) return null
  const lower = raw.toLowerCase()

  // System knowledge questions (English + Tanglish)
  if (/\b(?:battery|charge|charging)\b.*\b(?:left|percent|status|how|what|entha|undi)\b|\b(?:how\s+much\s+battery|battery\s+entha)\b/i.test(raw)) {
    return { kind: 'system', metric: 'battery', raw }
  }
  if (/\b(?:storage|disk\s+space|space\s+(?:is\s+)?left|free\s+space|hard\s+drive|how\s+much\s+space)\b|\bspace\s+entha\b/i.test(raw)) {
    return { kind: 'system', metric: 'storage', raw }
  }
  if (/\b(?:most\s+ram|using\s+ram|memory\s+hog|top\s+processes|using\s+most\s+memory)\b/i.test(raw)) {
    return { kind: 'system', metric: 'ram', raw }
  }
  if (/\b(?:macos\s+version|os\s+version|which\s+macos)\b/i.test(raw)) {
    return { kind: 'system', metric: 'os', raw }
  }
  if (/^(?:show\s+)?recent\s+files[.!?]*$/i.test(raw)) {
    return { kind: 'recents', raw }
  }

  // Contact count / list: "how many contacts do I have", "show all contacts"
  if (
    /\b(?:how\s+many\s+contacts|total\s+contacts|contacts\s+count|all\s+(?:my\s+)?contacts|show\s+(?:my\s+)?contacts)\b/i.test(
      raw,
    )
  ) {
    return { kind: 'contact_summary', raw }
  }

  // Reverse phone lookup: "whose number is 9398097533"
  const reverseNum = raw.match(
    /(?:whose\s+(?:number|phone)\s+is|who\s+is)\s+([+\d][\d\s-]{6,})[.!?]*$/i,
  )
  if (reverseNum) {
    return { kind: 'contact_reverse', number: reverseNum[1].replace(/\D/g, ''), raw }
  }

  // Local Contacts lookup (100% local, never sent to cloud LLM)
  if (!/^(?:open|launch|start)\b/i.test(raw)) {
    const contactMatch =
      raw.match(
        /^(?:please\s+)?(?:show(?:\s+me)?|find(?:\s+me)?|get(?:\s+me)?|what\s+is|give\s+me)?\s*(.+?)(?:'s)?\s+(?:mobile|phone|cell|contact)\s*(?:number|no\.?|details?)?[.!?]*$/i,
      ) ||
      raw.match(/^(.+?)\s+(?:mobile|phone|contact)\s*(?:number|no\.?)?\s+(?:cheppu|chupinchu|ivvu)[.!?]*$/i) ||
      raw.match(/^(?:contact|number\s+of|phone\s+of)\s+(.+?)[.!?]*$/i)
    if (contactMatch) {
      const target = contactMatch[1]
        .replace(/^(?:the|my|for|of)\s+/i, '')
        .replace(/[.!?]+$/g, '')
        .trim()
      if (target) {
        return { kind: 'contact', target, raw }
      }
    }
  }

  // Follow-up pronouns referring to the last found file/folder.
  if (/^(?:open|launch|start)\s+(?:it|that|this|the\s+folder|the\s+file)[.!?]*$/i.test(raw)) {
    return { kind: 'open_last', reveal: false, raw }
  }
  if (/^(?:show|reveal|open)\s+(?:it|that|this)\s+in\s+finder[.!?]*$/i.test(raw)) {
    return { kind: 'open_last', reveal: true, raw }
  }

  const explicitMacHint =
    /\b(?:in|on)\s+(?:my\s+)?mac\b|\bfolder\b|\bdirectory\b|\bdownloads\b|\bdesktop\b|\bdocuments\b|\bin\s+finder\b|\bchey\b|\bkaro\b/i.test(
      raw,
    )
  const wantFolder = /\b(?:folder|directory|dir)\b/i.test(raw)

  // WhatsApp message: "send hi to Feroz in WhatsApp" / "text hi to Akhil on WhatsApp"
  const waSend =
    raw.match(
      /^(?:please\s+)?(?:send|text|message|whatsapp)\s+(.+?)\s+to\s+(.+?)\s+(?:in|on|via)\s+whatsapp[.!?]*$/i,
    ) ||
    raw.match(
      /^(?:please\s+)?(?:open\s+whatsapp\s+(?:and|then)\s+(?:send|text|message))\s+(.+?)\s+to\s+(.+?)[.!?]*$/i,
    )
  if (waSend) {
    const message = waSend[1].replace(/^["']|["']$/g, '').trim()
    const target = waSend[2].trim()
    if (message && target) {
      return { kind: 'whatsapp_send', target, message, raw }
    }
  }

  // Tanglish: "<target> open chey" / "<target> delete chey" / "<target> find chey"
  const tanglishOpen = raw.match(/^(.+?)\s+open\s+(?:chey|cheyi|karo)[.!?]*$/i)
  if (tanglishOpen) {
    const target = cleanTarget(tanglishOpen[1])
    if (target) return { kind: 'open', target, wantFolder, explicitMacHint: true, raw }
  }
  const tanglishDelete = raw.match(/^(.+?)\s+(?:delete|trash|remove)\s+(?:chey|cheyi|karo)[.!?]*$/i)
  if (tanglishDelete) {
    const target = cleanTarget(tanglishDelete[1])
    if (target) return { kind: 'delete', target, wantFolder, explicitMacHint: true, raw }
  }
  const tanglishFind = raw.match(/^(.+?)\s+(?:find|search|ekkada)\s*(?:chey|cheyi|undi)?[.!?]*$/i)
  if (tanglishFind && explicitMacHint) {
    const target = cleanTarget(tanglishFind[1])
    if (target) return { kind: 'find', target, wantFolder, explicitMacHint: true, raw }
  }

  // Destructive: delete / trash
  const deleteMatch = raw.match(
    /^(?:please\s+)?(?:delete|move\s+to\s+trash|trash|remove)\s+(.+?)[.!?]*$/i,
  )
  if (deleteMatch) {
    const target = cleanTarget(deleteMatch[1])
    if (target) return { kind: 'delete', target, wantFolder, explicitMacHint: true, raw }
  }

  // Reveal in Finder
  const revealMatch = raw.match(
    /^(?:show|reveal)\s+(?:me\s+)?(.+?)\s+in\s+finder[.!?]*$/i,
  )
  if (revealMatch) {
    const target = cleanTarget(revealMatch[1])
    if (target) return { kind: 'reveal', target, wantFolder, explicitMacHint, raw }
  }

  // Compound open: "open <app> and <follow-up>"
  const compoundOpen = raw.match(
    /^(?:please\s+)?(?:open|launch|start)\s+(.+?)\s+(?:and|then)\s+(.+?)[.!?]*$/i,
  )
  if (compoundOpen) {
    const firstTarget = cleanTarget(compoundOpen[1])
    const followAction = compoundOpen[2].trim()
    if (firstTarget && !/\b(?:tab|website|url|link|browser)\b/i.test(firstTarget.toLowerCase())) {
      return {
        kind: 'open',
        target: firstTarget,
        followAction,
        wantFolder,
        explicitMacHint,
        raw,
      }
    }
  }

  // Open / launch
  const openMatch = raw.match(
    /^(?:please\s+)?(?:open|launch|start)\s+(.+?)[.!?]*$/i,
  )
  if (openMatch) {
    const rest = openMatch[1].trim()
    if (!/\b(?:tab|website|url|link|browser)\b/i.test(lower)) {
      const target = cleanTarget(rest)
      if (target) return { kind: 'open', target, wantFolder, explicitMacHint, raw }
    }
  }

  // Find / locate / "where is my ..." / "largest files in ..." / "send me ... folder in my Mac"
  const findMatch = raw.match(
    /^(?:please\s+)?(?:find(?:\s+me)?|locate|search(?:\s+for)?|where\s+is|show\s+me|send\s+me)\s+(.+?)[.!?]*$/i,
  )
  if (findMatch) {
    const rest = findMatch[1].trim()
    if (
      !/^(?:out|about|why|how|when|who|what)\b/i.test(rest) &&
      (explicitMacHint ||
        !/\b(?:diagram|chart|image|photo|picture|video|movie|recipe|weather|news|price|stock)\b/i.test(
          rest,
        ))
    ) {
      if (!/^send\s+me\b/i.test(raw) || explicitMacHint) {
        const target = cleanTarget(rest)
        if (target) {
          return { kind: 'find', target, wantFolder, explicitMacHint, raw }
        }
      }
    }
  }

  return null
}

// ---------------------------------------------------------------------------
// App & file/folder search + normalized scoring
// ---------------------------------------------------------------------------

function listApps() {
  const dirs = ['/Applications', '/System/Applications', join(getHome(), 'Applications')]
  const apps = []
  for (const dir of dirs) {
    try {
      for (const entry of readdirSync(dir)) {
        if (entry.endsWith('.app')) {
          apps.push({ name: entry.slice(0, -4), path: join(dir, entry) })
        }
      }
    } catch {
      /* ignore missing dir */
    }
  }
  return apps
}

export function findInstalledApp(target) {
  const norm = target.toLowerCase().trim()
  const aliased = (APP_ALIASES[norm] ?? target).toLowerCase()
  const apps = listApps()
  const exact = apps.find(
    (a) => a.name.toLowerCase() === norm || a.name.toLowerCase() === aliased,
  )
  if (exact) return exact
  const starts = apps.find(
    (a) =>
      a.name.toLowerCase().startsWith(norm) ||
      a.name.toLowerCase().startsWith(aliased),
  )
  if (starts) return starts
  return (
    apps.find(
      (a) =>
        a.name.toLowerCase().includes(norm) ||
        a.name.toLowerCase().includes(aliased),
    ) ?? null
  )
}

function stemToken(t) {
  return t.length >= 4 && t.endsWith('s') ? t.slice(0, -1) : t
}

function scoreMatch(fullPath, tokens, wantFolder, stats) {
  const name = basename(fullPath).toLowerCase()
  const baseNoExt = extname(name) ? name.slice(0, -extname(name).length) : name
  const isDir = stats.isDirectory()

  let score = 0
  const joined = tokens.join(' ')
  const hyphenated = tokens.join('-')
  const stems = tokens.map(stemToken)
  const stemJoined = stems.join(' ')
  const tokenMatches = (t) => name.includes(t) || name.includes(stemToken(t))

  if (name === joined || name === hyphenated || baseNoExt === joined || baseNoExt === hyphenated) {
    score = 0.92
  } else if (name === stemJoined || baseNoExt === stemJoined) {
    score = 0.86
  } else if (name.startsWith(joined) || name.startsWith(hyphenated) || name.startsWith(stemJoined)) {
    score = 0.82
  } else if (tokens.every(tokenMatches)) {
    score = 0.74
  } else {
    const matched = tokens.filter(tokenMatches).length
    const minRequired =
      tokens.length <= 2 ? tokens.length : Math.ceil(tokens.length * 0.65)
    if (matched < minRequired) return { score: 0, isDir }
    score = 0.55 + (matched / tokens.length) * 0.12
  }

  if (wantFolder && isDir) score += 0.04
  if (wantFolder && !isDir) score -= 0.12

  const dirs = getKnownDirs()
  if (
    fullPath.startsWith(dirs.desktop) ||
    fullPath.startsWith(dirs.documents) ||
    fullPath.startsWith(dirs.downloads)
  ) {
    score += 0.03
  }

  return { score: Math.max(0, Math.min(0.99, Number(score.toFixed(2)))), isDir }
}

/**
 * Search the Mac Knowledge Index + Spotlight (`mdfind`) for files/folders.
 */
export async function findMacTarget(target, { wantFolder = false } = {}) {
  const norm = cleanTarget(target).toLowerCase()
  const dirs = getKnownDirs()
  if (dirs[norm] && existsSync(dirs[norm])) {
    const st = statSync(dirs[norm])
    return [
      {
        name: basename(dirs[norm]),
        path: dirs[norm],
        parentName: basename(dirname(dirs[norm])) || 'Mac',
        isDir: true,
        size: st.size,
        mtimeMs: st.mtimeMs,
        score: 1.0,
      },
    ]
  }

  const idx = refreshMacIndex()
  const learnedPath = idx.aliases[norm]
  const tokens = norm.split(/\s+/).filter((t) => t.length >= 2)
  if (tokens.length === 0) return []

  const candidates = new Set()

  // 1. From local metadata index
  for (const e of idx.entries) {
    const lower = e.name.toLowerCase()
    if (tokens.some((t) => lower.includes(t) || lower.includes(stemToken(t)))) {
      candidates.add(e.path)
    }
  }

  // 2. Live Spotlight query (skipped when using an isolated test home)
  if (!process.env.JARVIS_MAC_HOME) {
    try {
      const { stdout } = await execFileAsync(
        'mdfind',
        ['-onlyin', getHome(), '-name', tokens.join(' ')],
        { timeout: 2500 },
      )
      for (const line of stdout.split('\n')) {
        const p = line.trim()
        if (p && !isExcludedPath(p)) candidates.add(p)
      }
    } catch {
      /* ignore mdfind errors */
    }
  }

  const ranked = []
  for (const p of candidates) {
    let st
    try {
      st = statSync(p)
    } catch {
      continue
    }
    const { score, isDir } = scoreMatch(p, tokens, wantFolder, st)
    if (score > 0) {
      const isLearned = Boolean(learnedPath && p === learnedPath)
      const boost = isLearned ? 0.25 : 0
      ranked.push({
        name: basename(p),
        path: p,
        parentName: basename(dirname(p)) || 'Mac',
        isDir,
        size: st.size,
        mtimeMs: st.mtimeMs,
        learned: isLearned,
        score: Math.min(1.0, Number((score + boost).toFixed(2))),
      })
    }
  }

  // If a learned alias exists and is valid, ensure it's included even if depth > 2
  if (learnedPath && existsSync(learnedPath) && !ranked.some((r) => r.path === learnedPath)) {
    const st = statSync(learnedPath)
    ranked.unshift({
      name: basename(learnedPath),
      path: learnedPath,
      parentName: basename(dirname(learnedPath)) || 'Mac',
      isDir: st.isDirectory(),
      size: st.size,
      mtimeMs: st.mtimeMs,
      score: 0.99,
    })
  }

  ranked.sort((a, b) => b.score - a.score || b.mtimeMs - a.mtimeMs || a.path.length - b.path.length)
  return ranked.slice(0, 5)
}

export async function openPathOnMac(targetPath, { reveal = false, isApp = false } = {}) {
  if (process.env.JARVIS_MAC_DRY_RUN === '1') return
  const args = isApp
    ? ['-a', targetPath]
    : reveal
      ? ['-R', targetPath]
      : [targetPath]
  await execFileAsync('open', args, { timeout: 3000 })
}

function getAddressBookDbs() {
  const abDir =
    process.env.JARVIS_ADDRESSBOOK_DIR ||
    join(getHome(), 'Library', 'Application Support', 'AddressBook')
  const dbs = []
  const rootDb = join(abDir, 'AddressBook-v22.abcddb')
  if (existsSync(rootDb)) dbs.push(rootDb)
  const sourcesDir = join(abDir, 'Sources')
  if (existsSync(sourcesDir)) {
    try {
      for (const entry of readdirSync(sourcesDir)) {
        const db = join(sourcesDir, entry, 'AddressBook-v22.abcddb')
        if (existsSync(db)) dbs.push(db)
      }
    } catch {
      /* ignore */
    }
  }
  return dbs
}

function loadAllContactsFromAddressBook() {
  const dbs = getAddressBookDbs()
  const byName = new Map()
  const sql = `SELECT trim(coalesce(r.ZFIRSTNAME,'') || ' ' || coalesce(r.ZLASTNAME,'')), coalesce(r.ZNICKNAME,''), coalesce(r.ZORGANIZATION,''), coalesce(p.ZFULLNUMBER,'') FROM ZABCDRECORD r LEFT JOIN ZABCDPHONENUMBER p ON p.ZOWNER = r.Z_PK WHERE r.ZFIRSTNAME IS NOT NULL OR r.ZLASTNAME IS NOT NULL OR r.ZNICKNAME IS NOT NULL OR r.ZORGANIZATION IS NOT NULL;`

  for (const db of dbs) {
    try {
      const stdout = execFileSync(
        'sqlite3',
        ['-readonly', '-separator', '|', db, sql],
        { encoding: 'utf8', timeout: 2500 },
      )
      for (const line of stdout.split('\n')) {
        if (!line.trim()) continue
        const [fullName, nick, org, phone] = line.split('|').map((s) => (s ?? '').trim())
        const displayName = fullName || nick || org
        if (!displayName) continue
        const key = displayName.toLowerCase()
        if (!byName.has(key)) {
          byName.set(key, { name: displayName, nick, org, phones: [] })
        }
        if (phone && !byName.get(key).phones.includes(phone)) {
          byName.get(key).phones.push(phone)
        }
      }
    } catch {
      /* ignore locked/empty db */
    }
  }
  return [...byName.values()]
}

/**
 * Query macOS Contacts 100% locally from the Mac Knowledge Index (never sent to LLM).
 */
export async function lookupLocalContact(target) {
  const tokens = target
    .toLowerCase()
    .split(/\s+/)
    .filter((t) => t.length >= 2)
  if (tokens.length === 0) return []

  const idx = refreshMacIndex()
  const contacts = idx.contacts.length > 0 ? idx.contacts : loadAllContactsFromAddressBook()

  const scored = []
  for (const c of contacts) {
    if (!c.phones || c.phones.length === 0) continue
    const hay = `${c.name} ${c.nick ?? ''} ${c.org ?? ''}`.toLowerCase()
    const matched = tokens.filter((t) => hay.includes(t)).length
    if (matched === 0) continue
    const ratio = matched / tokens.length
    const exactBonus = c.name.toLowerCase() === target.toLowerCase() ? 0.2 : 0
    scored.push({
      name: c.name,
      phones: c.phones,
      score: Number((ratio + exactBonus).toFixed(2)),
    })
  }

  scored.sort((a, b) => b.score - a.score || a.name.length - b.name.length)
  return scored.slice(0, 5)
}

function moveToTrash(targetPath) {
  const trashDir = getTrashDir()
  mkdirSync(trashDir, { recursive: true })
  const base = basename(targetPath)
  let dest = join(trashDir, base)
  if (existsSync(dest)) {
    dest = join(trashDir, `${base}-${Date.now()}`)
  }
  renameSync(targetPath, dest)
  return dest
}

async function queryMacSystem(metric, requestId) {
  if (metric === 'battery') {
    const { stdout } = await execFileAsync('pmset', ['-g', 'batt'], { timeout: 2000 })
    const pct = stdout.match(/(\d+%)/)?.[1] ?? 'unknown'
    const state = /discharging/i.test(stdout)
      ? 'discharging'
      : /charged/i.test(stdout)
        ? 'charged'
        : /charging/i.test(stdout)
          ? 'charging'
          : 'on power'
    return {
      answer: `Battery is at ${pct}, ${state}, sir.`,
      card: {
        requestId,
        cardType: 'general',
        visualType: 'stat',
        title: 'Mac Battery',
        subtitle: state,
        facts: [{ label: 'Level', value: pct }],
        summary: `Battery is at ${pct} (${state}).`,
      },
    }
  }

  if (metric === 'storage') {
    const { stdout } = await execFileAsync('df', ['-h', getHome()], { timeout: 2000 })
    const lines = stdout.trim().split('\n')
    const cols = lines[lines.length - 1]?.trim().split(/\s+/) ?? []
    const avail = cols[3] ?? 'unknown'
    const size = cols[1] ?? 'unknown'
    const cap = cols[4] ?? ''
    return {
      answer: `You have ${avail} free out of ${size}, sir.`,
      card: {
        requestId,
        cardType: 'general',
        visualType: 'stat',
        title: 'Mac Storage',
        subtitle: `${cap} used`,
        facts: [
          { label: 'Available', value: avail },
          { label: 'Total', value: size },
        ],
        summary: `${avail} free of ${size} (${cap} used).`,
      },
    }
  }

  if (metric === 'ram') {
    const { stdout } = await execFileAsync('ps', ['-Arcwwwxo', '%mem,comm'], {
      timeout: 2000,
    })
    const top = stdout
      .trim()
      .split('\n')
      .slice(1, 5)
      .map((l) => l.trim().split(/\s+/))
      .map(([mem, ...cmd]) => ({ mem: `${mem}%`, name: cmd.join(' ') }))
    const lead = top[0]
    return {
      answer: lead
        ? `${lead.name} is using the most memory right now at ${lead.mem}, sir.`
        : 'Could not read memory usage, sir.',
      card: {
        requestId,
        cardType: 'general',
        visualType: 'none',
        title: 'Top Memory Processes',
        subtitle: 'MacBook Air RAM',
        facts: top.map((p) => ({ label: p.name, value: p.mem })),
        summary: lead ? `${lead.name} is highest at ${lead.mem}.` : '',
      },
    }
  }

  const { stdout } = await execFileAsync('sw_vers', [], { timeout: 2000 })
  const ver = stdout.match(/ProductVersion:\s*(.+)/)?.[1]?.trim() ?? 'macOS'
  return {
    answer: `You are running macOS ${ver}, sir.`,
    card: {
      requestId,
      cardType: 'general',
      visualType: 'none',
      title: 'macOS Version',
      subtitle: ver,
      facts: [{ label: 'Version', value: ver }],
      summary: `macOS ${ver}`,
    },
  }
}

// ---------------------------------------------------------------------------
// Confirm-Before-Open & Pending Resolution
// ---------------------------------------------------------------------------

function buildChoiceCard(choices, query, requestId) {
  return {
    requestId,
    cardType: 'general',
    visualType: 'none',
    title: `Which "${query}"?`,
    subtitle: 'Confirm before opening',
    facts: choices.map((c, i) => ({
      label: `${i + 1}. ${c.name} (${c.parentName})`,
      value: `${shortPath(c.path)} · ${formatModified(c.mtimeMs)} · ${formatSize(c.size, c.isDir)}`,
    })),
    summary: `Found ${choices.length} similar matches. Pick one by number, folder name, or tap below.`,
    followUps: [
      ...choices.map((c, i) => `${i + 1}. ${c.name} (${c.parentName})`),
      'Cancel',
    ],
  }
}

/**
 * Resolve an active confirmation prompt (`open` choice or `delete` yes/no).
 * Returns `null` if there is no active confirmation or it expired (>15s).
 */
export async function resolvePendingMacConfirm(text, sessionCtx, requestId) {
  const pending = sessionCtx.pendingMacConfirm
  if (!pending) return null
  if (Date.now() > pending.expiresAt) {
    sessionCtx.pendingMacConfirm = null
    return null
  }

  const raw = String(text ?? '').trim()
  const lower = raw.toLowerCase()

  if (/^(?:cancel|no|nope|never\s*mind|stop|abort|vaddu|oddu)[.!?]*$/i.test(raw)) {
    sessionCtx.pendingMacConfirm = null
    return {
      answer: 'Cancelled, sir. Nothing was changed.',
      card: null,
    }
  }

  if (pending.kind === 'delete') {
    if (/^(?:yes|yeah|yep|confirm|delete\s+it|move\s+to\s+trash|proceed|ok|okay|avunu|chey)[.!?]*$/i.test(raw)) {
      sessionCtx.pendingMacConfirm = null
      if (!existsSync(pending.target.path)) {
        return { answer: `${pending.target.name} no longer exists, sir.`, card: null }
      }
      moveToTrash(pending.target.path)
      return {
        answer: `Moved ${pending.target.name} to Trash, sir.`,
        card: {
          requestId,
          cardType: 'general',
          visualType: 'none',
          title: pending.target.name,
          subtitle: 'Moved to Trash',
          facts: [{ label: 'Original Path', value: shortPath(pending.target.path) }],
          summary: `Moved ${shortPath(pending.target.path)} to Trash.`,
        },
      }
    }
    sessionCtx.pendingMacConfirm = null
    return {
      answer: 'Cancelled deletion, sir. The file remains untouched.',
      card: null,
    }
  }

  if (pending.kind === 'whatsapp_send') {
    if (/^(?:yes|yeah|yep|confirm|send\s+it|proceed|ok|okay|avunu|chey)[.!?]*$/i.test(raw)) {
      sessionCtx.pendingMacConfirm = null
      const digits = pending.phone.replace(/\D/g, '')
      const phone = digits.length === 10 ? `91${digits}` : digits
      const waUrl = `whatsapp://send?phone=${encodeURIComponent(phone)}&text=${encodeURIComponent(pending.message)}`
      await openPathOnMac(waUrl)
      return {
        answer: `Opened WhatsApp chat with ${pending.name} with "${pending.message}" ready, sir.`,
        card: {
          requestId,
          cardType: 'general',
          visualType: 'none',
          title: `WhatsApp · ${pending.name}`,
          subtitle: 'Ready in WhatsApp',
          facts: [
            { label: 'To', value: `${pending.name} (${pending.phone})` },
            { label: 'Message', value: pending.message },
          ],
          summary: `Opened WhatsApp with message "${pending.message}".`,
        },
      }
    }
    sessionCtx.pendingMacConfirm = null
    return { answer: 'Cancelled WhatsApp message, sir.', card: null }
  }

  if (pending.kind === 'contact') {
    const choices = pending.choices
    let picked = null
    if (/\b(?:1|1st|first|one)\b/i.test(lower)) picked = choices[0]
    else if (/\b(?:2|2nd|second|two)\b/i.test(lower)) picked = choices[1]
    else if (/\b(?:3|3rd|third|three)\b/i.test(lower)) picked = choices[2]
    if (!picked) {
      picked = choices.find((c) => lower.includes(c.name.toLowerCase())) ?? null
    }
    if (!picked) {
      return {
        answer: `Please say 1, 2, or ${choices.length}, or say cancel, sir.`,
        card: null,
      }
    }
    sessionCtx.pendingMacConfirm = null
    return {
      answer: `${picked.name}'s number is ${picked.phones[0]}, sir.`,
      card: {
        requestId,
        cardType: 'general',
        visualType: 'none',
        title: picked.name,
        subtitle: 'Mac Contacts (Local)',
        facts: picked.phones.map((num, i) => ({
          label: i === 0 ? 'Mobile' : `Number ${i + 1}`,
          value: num,
        })),
        summary: `Local contact from your Mac.`,
      },
    }
  }

  // kind === 'open'
  const choices = pending.choices
  let picked = null

  if (/\b(?:1|1st|first|one)\b/i.test(lower) && !/\b(?:2|3|second|third)\b/i.test(lower)) {
    picked = choices[0]
  } else if (/\b(?:2|2nd|second|two)\b/i.test(lower)) {
    picked = choices[1]
  } else if (/\b(?:3|3rd|third|three)\b/i.test(lower)) {
    picked = choices[2]
  }

  if (!picked) {
    picked =
      choices.find(
        (c) =>
          lower.includes(c.parentName.toLowerCase()) ||
          lower.includes(c.name.toLowerCase()),
      ) ?? null
  }

  if (!picked) {
    return {
      answer: `Please say 1, 2, or ${choices.length}, or say cancel, sir.`,
      card: buildChoiceCard(choices, pending.query, requestId),
    }
  }

  sessionCtx.pendingMacConfirm = null
  await openPathOnMac(picked.path)
  sessionCtx.lastFoundPath = picked.path
  learnAlias(pending.query, picked.path)
  recordRecent(picked)

  return {
    answer: `Opening ${picked.name} from ${picked.parentName}, sir.`,
    card: {
      requestId,
      cardType: 'general',
      visualType: 'none',
      title: picked.name,
      subtitle: picked.isDir ? 'Mac Folder' : 'Mac File',
      facts: [{ label: 'Location', value: shortPath(picked.path) }],
      summary: `Opened ${shortPath(picked.path)}.`,
      followUps: ['Show in Finder'],
    },
  }
}

/**
 * Execute a parsed Mac action and return `{ answer, card }` or `null` if
 * the query didn't match any local file/app (so the caller can fall back).
 */
export async function runMacAction(action, sessionCtx, requestId) {
  if (action.kind === 'whatsapp_send') {
    const matches = await lookupLocalContact(action.target)
    if (matches.length === 0) {
      return {
        answer: `I couldn't find ${action.target} in your Mac Contacts, sir. Say "Open WhatsApp" if you'd like me to open the app.`,
        card: null,
      }
    }
    const best = matches[0]
    sessionCtx.pendingMacConfirm = {
      kind: 'whatsapp_send',
      name: best.name,
      phone: best.phones[0],
      message: action.message,
      expiresAt: Date.now() + 15_000,
    }
    return {
      answer: `Confirm sending "${action.message}" to ${best.name} on WhatsApp, sir?`,
      card: {
        requestId,
        cardType: 'general',
        visualType: 'none',
        title: `WhatsApp · ${best.name}`,
        subtitle: 'Confirm before opening chat',
        facts: [
          { label: 'To', value: `${best.name} (${best.phones[0]})` },
          { label: 'Message', value: action.message },
        ],
        summary: 'Say "yes" to open this pre-filled message in WhatsApp, or "cancel".',
        followUps: ['Yes', 'Cancel'],
      },
    }
  }

  if (action.kind === 'contact_summary') {
    const idx = refreshMacIndex(true)
    const total = idx.contacts.length
    const withPhones = idx.contacts.filter((c) => c.phones?.length > 0)
    return {
      answer: `You have ${total} contacts indexed locally on your Mac, ${withPhones.length} with phone numbers, sir.`,
      card: {
        requestId,
        cardType: 'general',
        visualType: 'stat',
        title: 'Mac Contacts Index',
        subtitle: '100% Local · Never uploaded',
        facts: [
          { label: 'Total Contacts', value: String(total) },
          { label: 'With Phone', value: String(withPhones.length) },
        ],
        summary: `All ${total} contacts are indexed locally in ~/.jarvis/mac_index.json.`,
      },
    }
  }

  if (action.kind === 'contact_reverse') {
    const idx = refreshMacIndex()
    const needle = action.number.slice(-8)
    const hit = idx.contacts.find((c) =>
      (c.phones ?? []).some((p) => p.replace(/\D/g, '').endsWith(needle)),
    )
    if (!hit) {
      return {
        answer: `I couldn't find any contact matching that number in your Mac Contacts, sir.`,
        card: null,
      }
    }
    return {
      answer: `That number belongs to ${hit.name}, sir.`,
      card: {
        requestId,
        cardType: 'general',
        visualType: 'none',
        title: hit.name,
        subtitle: 'Mac Contacts (Local)',
        facts: hit.phones.map((num, i) => ({
          label: i === 0 ? 'Mobile' : `Number ${i + 1}`,
          value: num,
        })),
        summary: 'Matched locally from your Mac Contacts.',
      },
    }
  }

  if (action.kind === 'contact') {
    const matches = await lookupLocalContact(action.target)
    if (matches.length === 0) {
      return {
        answer: `I couldn't find ${action.target} in your Mac Contacts, sir.`,
        card: null,
      }
    }
    const best = matches[0]
    const lead = matches.length > 1 ? best.score - matches[1].score : 1
    if (matches.length > 1 && lead < 0.25) {
      const choices = matches.slice(0, 3)
      sessionCtx.pendingMacConfirm = {
        kind: 'contact',
        choices,
        expiresAt: Date.now() + 15_000,
      }
      const list = choices.map((c, i) => `${i + 1}, ${c.name}`).join('. ')
      return {
        answer: `I found ${choices.length} contacts. Which one, sir? ${list}.`,
        card: {
          requestId,
          cardType: 'general',
          visualType: 'none',
          title: `Which "${action.target}"?`,
          subtitle: 'Mac Contacts (Local)',
          facts: choices.map((c, i) => ({
            label: `${i + 1}. ${c.name}`,
            value: c.phones[0],
          })),
          summary: 'Fetched locally from your Mac Contacts.',
          followUps: [...choices.map((c, i) => `${i + 1}. ${c.name}`), 'Cancel'],
        },
      }
    }
    return {
      answer: `${best.name}'s number is ${best.phones.join(' or ')}, sir.`,
      card: {
        requestId,
        cardType: 'general',
        visualType: 'none',
        title: best.name,
        subtitle: 'Mac Contacts (Local)',
        facts: best.phones.map((num, i) => ({
          label: i === 0 ? 'Mobile' : `Number ${i + 1}`,
          value: num,
        })),
        summary: 'Fetched locally from your Mac Contacts.',
      },
    }
  }

  if (action.kind === 'system') {
    return await queryMacSystem(action.metric, requestId)
  }

  if (action.kind === 'recents') {
    const idx = loadIndex()
    if (idx.recents.length === 0) {
      return { answer: 'No recent files recorded yet, sir.', card: null }
    }
    return {
      answer: `Your most recent item is ${idx.recents[0].name}, sir.`,
      card: {
        requestId,
        cardType: 'general',
        visualType: 'none',
        title: 'Recent Files & Folders',
        subtitle: 'Mac Knowledge Index',
        facts: idx.recents.slice(0, 4).map((r) => ({
          label: r.name,
          value: shortPath(r.path),
        })),
        summary: `Showing ${Math.min(4, idx.recents.length)} recent items.`,
      },
    }
  }

  if (action.kind === 'open_last') {
    const last = sessionCtx.lastFoundPath
    if (!last || !existsSync(last)) {
      return {
        answer: "I don't have a recent file or folder to open, sir. What should I look for?",
        card: null,
      }
    }
    await openPathOnMac(last, { reveal: action.reveal })
    const name = basename(last)
    return {
      answer: action.reveal ? `Revealing ${name} in Finder, sir.` : `Opening ${name}, sir.`,
      card: {
        requestId,
        cardType: 'general',
        visualType: 'none',
        title: name,
        subtitle: action.reveal ? 'Revealed in Finder' : 'Opened on Mac',
        facts: [{ label: 'Path', value: shortPath(last) }],
        summary: `${action.reveal ? 'Revealed' : 'Opened'} ${shortPath(last)}`,
        followUps: ['Show in Finder'],
      },
    }
  }

  if (action.kind === 'open') {
    const app = findInstalledApp(action.target)
    if (app && !action.wantFolder) {
      await openPathOnMac(app.path, { isApp: true })
      sessionCtx.lastFoundPath = app.path
      const answer = action.followAction
        ? `Opening ${app.name}, sir. I can't automatically ${action.followAction.replace(/^(to\s+)/i, '')} inside ${app.name} yet.`
        : `Opening ${app.name}, sir.`
      return {
        answer,
        card: {
          requestId,
          cardType: 'general',
          visualType: 'none',
          title: app.name,
          subtitle: 'Mac Application',
          facts: [{ label: 'Path', value: app.path }],
          summary: action.followAction
            ? `Launched ${app.name}. Follow-up "${action.followAction}" requires manual input.`
            : `Launched ${app.name}.`,
        },
      }
    }
    if (action.followAction) {
      return null
    }
  }

  const matches = await findMacTarget(action.target, {
    wantFolder: action.wantFolder,
  })

  if (matches.length === 0) {
    if (!action.explicitMacHint && action.kind === 'find') {
      return null
    }
    return {
      answer: `I'm afraid I couldn't find ${action.target} on your Mac, sir.`,
      card: null,
    }
  }

  const best = matches[0]
  sessionCtx.lastFoundPath = best.path

  // Destructive delete ALWAYS confirms even for a single match (Trash only)
  if (action.kind === 'delete') {
    sessionCtx.pendingMacConfirm = {
      kind: 'delete',
      target: best,
      expiresAt: Date.now() + 15_000,
    }
    return {
      answer: `Are you sure you want to move ${best.name} at ${shortPath(best.path)} to Trash, sir?`,
      card: {
        requestId,
        cardType: 'general',
        visualType: 'none',
        title: `Trash "${best.name}"?`,
        subtitle: 'Confirmation required',
        facts: [
          { label: 'Exact Path', value: shortPath(best.path) },
          { label: 'Modified', value: formatModified(best.mtimeMs) },
          { label: 'Size', value: formatSize(best.size, best.isDir) },
        ],
        summary: `Say "yes" to move ${shortPath(best.path)} to Trash, or "cancel".`,
        followUps: ['Yes', 'Cancel'],
      },
    }
  }

  if (action.kind === 'open' || action.kind === 'reveal') {
    const reveal = action.kind === 'reveal'
    const lead = matches.length > 1 ? best.score - matches[1].score : 1.0
    const strongSingle = Boolean(best.learned) || (best.score >= 0.9 && lead >= 0.25)

    if (!strongSingle) {
      const choices = matches.slice(0, 3)
      sessionCtx.pendingMacConfirm = {
        kind: 'open',
        query: cleanTarget(action.target).toLowerCase(),
        choices,
        expiresAt: Date.now() + 15_000,
      }
      const listSpoken = choices
        .map((c, i) => `${i + 1}, ${c.name} in ${c.parentName}`)
        .join('. ')
      return {
        answer: `I found ${choices.length} similar matches. Which one, sir? ${listSpoken}.`,
        card: buildChoiceCard(choices, action.target, requestId),
      }
    }

    await openPathOnMac(best.path, { reveal })
    recordRecent(best)
    return {
      answer: reveal
        ? `Revealing ${best.name} in Finder, sir.`
        : `Opening ${best.name}, sir.`,
      card: {
        requestId,
        cardType: 'general',
        visualType: 'none',
        title: best.name,
        subtitle: best.isDir ? 'Mac Folder' : 'Mac File',
        facts: [
          { label: 'Location', value: shortPath(best.path) },
          { label: 'Modified', value: formatModified(best.mtimeMs) },
        ],
        summary: `${reveal ? 'Revealed' : 'Opened'} ${shortPath(best.path)}.`,
        followUps: reveal ? ['Open it'] : ['Show in Finder'],
      },
    }
  }

  // kind === 'find'
  return {
    answer: `I found ${best.name} in ${best.parentName}, sir. Would you like me to open it?`,
    card: {
      requestId,
      cardType: 'general',
      visualType: 'none',
      title: best.name,
      subtitle: best.isDir ? 'Mac Folder Found' : 'Mac File Found',
      facts: matches.slice(0, 3).map((m, i) => ({
        label: i === 0 ? 'Best match' : `Match ${i + 1}`,
        value: `${shortPath(m.path)} · ${formatModified(m.mtimeMs)}`,
      })),
      summary: `Found ${best.isDir ? 'folder' : 'file'} at ${shortPath(best.path)}.`,
      followUps: ['Open it', 'Show in Finder'],
    },
  }
}

/**
 * Compact, privacy-safe summary of the user's Mac context (OS, timezone,
 * Desktop/Documents/Downloads top items, recents, and Applications) so every
 * LLM turn has live awareness of the local machine.
 */
export function buildMacContextSummary() {
  const idx = refreshMacIndex()
  const dirs = getKnownDirs()
  const topIn = (root, limit = 12) =>
    idx.entries
      .filter((e) => dirname(e.path) === root)
      .slice(0, limit)
      .map((e) => `${e.name}${e.isDir ? '/' : ''}`)

  const desktop = topIn(dirs.desktop, 12)
  const downloads = topIn(dirs.downloads, 8)
  const documents = topIn(dirs.documents, 8)
  const recents = idx.recents.slice(0, 6).map((r) => r.name)
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone

  let apps = []
  try {
    apps = readdirSync(dirs.applications)
      .filter((a) => a.endsWith('.app'))
      .map((a) => a.replace(/\.app$/, ''))
      .slice(0, 20)
  } catch {
    /* ignore */
  }

  return [
    `Mac Context (always available):`,
    `- OS: ${process.platform} (${process.arch}), Home: ${getHome()}, Timezone: ${tz}`,
    desktop.length ? `- Desktop top items: ${desktop.join(', ')}` : '',
    documents.length ? `- Documents top items: ${documents.join(', ')}` : '',
    downloads.length ? `- Downloads top items: ${downloads.join(', ')}` : '',
    recents.length ? `- Recently accessed on Mac: ${recents.join(', ')}` : '',
    apps.length ? `- Installed Applications sample: ${apps.join(', ')}` : '',
    `- For Maps/directions or location queries, open Apple Maps (https://maps.apple.com/?q=...) or answer using the user's timezone (${tz}) and web search.`,
  ]
    .filter(Boolean)
    .join('\n')
}
