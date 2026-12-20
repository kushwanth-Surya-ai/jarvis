import { execFile } from 'node:child_process'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { basename, extname, join } from 'node:path'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

const IMAGE_EXTS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.heic', '.gif'])

const FILTER_KEYWORDS = {
  night: ['night', 'evening', 'sunset', 'dusk', 'lights', 'illuminated', 'dark', 'skyline'],
  food: ['food', 'dish', 'cuisine', 'restaurant', 'cafe', 'coffee', 'chocolate', 'street food', 'meal', 'biryani', 'dosa', 'croissant'],
  places: ['palace', 'temple', 'park', 'tower', 'bridge', 'monument', 'street', 'building', 'city', 'lake', 'fort', 'garden', 'architecture'],
  recent: [],
}

function getHome() {
  return process.env.JARVIS_MAC_HOME || homedir()
}

function cleanGallerySubject(raw) {
  return raw
    .replace(/\b(?:some|few|nice|good|beautiful|best|hd|high\s+res)\b/gi, '')
    .replace(/\b(?:pictures|photos|images|pics|wallpaper|wallpapers)\b/gi, '')
    .replace(/\b(?:of|from|in|on|about|instead)\b/gi, ' ')
    .replace(/\b(?:chupinchu|chupinchandi|dikhao)\b/gi, '')
    .replace(/^(?:the|my|naa|mine)\s+/i, '')
    .replace(/[.!?]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * Parse gallery & visual-answer commands (English + Tanglish).
 * Returns null for non-gallery queries.
 */
export function parseGalleryCommand(text, hasActiveGallery = false) {
  const raw = String(text ?? '').trim()
  if (!raw) return null
  const lower = raw.toLowerCase()

  // Active gallery in-place controls
  if (hasActiveGallery) {
    if (/^(?:stop\s+slideshow|stop|exit\s+gallery|close\s+gallery|back)[.!?]*$/i.test(raw)) {
      return { kind: 'gallery_control', action: 'stop', raw }
    }
    if (/^(?:slideshow|start\s+slideshow|play\s+slideshow)[.!?]*$/i.test(raw)) {
      return { kind: 'gallery_control', action: 'slideshow', raw }
    }
    if (/^(?:next(?:\s+one|\s+picture|\s+photo)?|forward)[.!?]*$/i.test(raw)) {
      return { kind: 'gallery_control', action: 'next', raw }
    }
    if (/^(?:prev(?:ious)?(?:\s+one|\s+picture|\s+photo)?|go\s+back)[.!?]*$/i.test(raw)) {
      return { kind: 'gallery_control', action: 'prev', raw }
    }
    if (/^(?:more|more\s+images|more\s+pictures|load\s+more)[.!?]*$/i.test(raw)) {
      return { kind: 'gallery_control', action: 'more', raw }
    }
    if (/^(?:clear\s+filters?|remove\s+filters?|reset\s+filters?|show\s+all)[.!?]*$/i.test(raw)) {
      return { kind: 'gallery_filter', filter: 'all', raw }
    }
    if (/^(?:show\s+from\s+web|web\s+only|switch\s+to\s+web|use\s+web)[.!?]*$/i.test(raw)) {
      return { kind: 'gallery_source', source: 'web', raw }
    }
    if (/^(?:only\s+my\s+photos|my\s+photos\s+only|personal\s+only|switch\s+to\s+my\s+photos)[.!?]*$/i.test(raw)) {
      return { kind: 'gallery_source', source: 'personal', raw }
    }
    if (/^(?:set\s+(?:this\s+)?as\s+wallpaper|make\s+(?:this\s+)?wallpaper)[.!?]*$/i.test(raw)) {
      return { kind: 'gallery_action', action: 'wallpaper', raw }
    }
    if (/^(?:download\s+this(?:\s+one)?|save\s+this(?:\s+one)?)[.!?]*$/i.test(raw)) {
      return { kind: 'gallery_action', action: 'download', raw }
    }

    // Open Nth image: "open the third one", "open 3", "third one"
    const nthMatch = lower.match(
      /^(?:open\s+(?:the\s+)?)?(?:(\d+)(?:st|nd|rd|th)?|first|second|third|fourth|fifth|sixth|seventh|eighth)(?:\s+one|\s+picture|\s+photo)?[.!?]*$/,
    )
    if (nthMatch) {
      const words = {
        first: 1,
        second: 2,
        third: 3,
        fourth: 4,
        fifth: 5,
        sixth: 6,
        seventh: 7,
        eighth: 8,
      }
      const num = nthMatch[1]
        ? Number(nthMatch[1])
        : Object.entries(words).find(([w]) => lower.includes(w))?.[1]
      if (num && num >= 1) {
        return { kind: 'gallery_open_index', index: num - 1, raw }
      }
    }

    // Filter active gallery: "only night ones", "filter food", "recent ones only"
    const filterOnly = lower.match(
      /^(?:only\s+|filter\s+(?:by\s+)?)(night|food|places|recent)(?:\s+ones|\s+pictures|\s+photos)?(?:\s+only)?[.!?]*$/,
    )
    if (filterOnly) {
      return { kind: 'gallery_filter', filter: filterOnly[1], raw }
    }
    if (/^(?:recent\s+ones(?:\s+only)?)[.!?]*$/i.test(raw)) {
      return { kind: 'gallery_filter', filter: 'recent', raw }
    }

    // Subtopic filter in active gallery: "filter Eiffel Tower"
    const subFilter = raw.match(/^(?:filter|only)\s+(.+?)[.!?]*$/i)
    if (subFilter) {
      const term = cleanGallerySubject(subFilter[1])
      if (term) return { kind: 'gallery_subfilter', term, raw }
    }
  }

  // "Show <X> instead"
  const insteadMatch = raw.match(/^show\s+(?:me\s+)?(.+?)\s+instead[.!?]*$/i)
  if (insteadMatch) {
    const query = cleanGallerySubject(insteadMatch[1])
    if (query) {
      return {
        kind: 'gallery_show',
        query,
        personalOnly: /\b(?:my|mine|naa)\b/i.test(raw),
        raw,
      }
    }
  }

  // Tanglish: "Paris photos chupinchu" / "naa Bangalore pictures chupinchu"
  const tanglishShow = raw.match(
    /^(.+?)\s+(?:pictures|photos|images|pics)\s+(?:chupinchu|chupinchandi|dikhao)[.!?]*$/i,
  )
  if (tanglishShow) {
    const personalOnly = /\b(?:my|mine|naa)\b/i.test(raw)
    const query = cleanGallerySubject(tanglishShow[1])
    if (query) return { kind: 'gallery_show', query, personalOnly, raw }
  }

  // Explicit gallery request: "show me some Bangalore pictures", "filter Paris pictures", "my Bangalore pictures"
  const showPics = raw.match(
    /^(?:please\s+)?(?:show(?:\s+me)?|find(?:\s+me)?|get(?:\s+me)?|filter|display)?\s*(?:my|naa)?\s*(.+?)\s+(?:pictures|photos|images|pics)(?:\s+please)?[.!?]*$/i,
  )
  if (showPics) {
    const personalOnly = /\b(?:my|mine|naa)\b/i.test(raw)
    const query = cleanGallerySubject(showPics[1])
    if (query) return { kind: 'gallery_show', query, personalOnly, raw }
  }

  // Visual answer: "show me what X looks like", "show me what is dark chocolate", "Dark chocolate ante enti, chupinchu"
  const looksLike = raw.match(
    /^(?:show\s+me\s+)?what\s+(?:is\s+|are\s+|does\s+)?(.+?)(?:\s+looks?\s+like)?[.!?]*$/i,
  )
  if (looksLike && /\b(?:show\s+me|looks?\s+like|chupinchu)\b/i.test(raw)) {
    const query = cleanGallerySubject(looksLike[1])
    if (query) {
      return { kind: 'visual_answer', query, raw }
    }
  }
  const tanglishVisual = raw.match(/^(.+?)\s+ante\s+enti.*?(?:chupinchu|chupinchandi)[.!?]*$/i)
  if (tanglishVisual) {
    const query = cleanGallerySubject(tanglishVisual[1])
    if (query) return { kind: 'visual_answer', query, raw }
  }

  return null
}

/**
 * Scan ~/Pictures (and optional extra dirs) for personal local photos matching query.
 */
export function searchPersonalPhotos(query) {
  const picsDir = process.env.JARVIS_PICTURES_DIR || join(getHome(), 'Pictures')
  if (!existsSync(picsDir)) return []

  const tokens = query
    .toLowerCase()
    .split(/\s+/)
    .filter((t) => t.length >= 2)
  if (tokens.length === 0) return []

  const items = []
  const walk = (dir, depth) => {
    if (depth > 3 || items.length >= 24) return
    let entries
    try {
      entries = readdirSync(dir)
    } catch {
      return
    }
    for (const entry of entries) {
      if (entry.startsWith('.') || /hidden|photolibrary|thumbnails/i.test(entry)) continue
      const full = join(dir, entry)
      let st
      try {
        st = statSync(full)
      } catch {
        continue
      }
      if (st.isDirectory()) {
        walk(full, depth + 1)
        continue
      }
      const ext = extname(entry).toLowerCase()
      if (!IMAGE_EXTS.has(ext)) continue
      const hay = `${full}`.toLowerCase()
      if (tokens.every((t) => hay.includes(t))) {
        items.push({
          id: `local-${Buffer.from(full).toString('base64url').slice(0, 16)}`,
          title: basename(entry, ext),
          url: `/local-img?path=${encodeURIComponent(full)}`,
          localPath: full,
          source: 'My Photos',
          sourceUrl: '',
          date: new Date(st.mtimeMs).toLocaleDateString('en-US', {
            month: 'short',
            day: 'numeric',
            year: 'numeric',
          }),
          mtimeMs: st.mtimeMs,
          tags: detectTags(hay),
        })
      }
    }
  }
  walk(picsDir, 1)
  return items.slice(0, 12)
}

function detectTags(text) {
  const lower = text.toLowerCase()
  const tags = []
  for (const [tag, words] of Object.entries(FILTER_KEYWORDS)) {
    if (words.some((w) => lower.includes(w))) tags.push(tag)
  }
  return tags
}

/**
 * Fetch relevance-gated public web images from Wikimedia Commons (safe, free, credited).
 */
export async function searchWebGallery(query, { filter = '', limit = 12 } = {}) {
  const searchTerm = filter && filter !== 'all' && filter !== 'recent'
    ? `${query} ${filter}`
    : query

  const fetchCommons = async (qStr) => {
    const url = new URL('https://commons.wikimedia.org/w/api.php')
    url.searchParams.set('action', 'query')
    url.searchParams.set('generator', 'search')
    url.searchParams.set('gsrnamespace', '6')
    url.searchParams.set('gsrsearch', qStr)
    url.searchParams.set('gsrlimit', String(Math.min(24, limit * 2)))
    url.searchParams.set('prop', 'imageinfo')
    url.searchParams.set('iiprop', 'url|extmetadata|mime|size')
    url.searchParams.set('iiurlwidth', '800')
    url.searchParams.set('format', 'json')
    url.searchParams.set('origin', '*')

    const res = await fetch(url, {
      headers: { 'User-Agent': 'JarvisHUD/1.0 (https://github.com/jarvis-local; jarvis@localhost)' },
      signal: AbortSignal.timeout(5000),
    })
    if (!res.ok) return []
    const data = await res.json()
    return Object.values(data?.query?.pages ?? {})
  }

  let pages = await fetchCommons(`${searchTerm} filetype:bitmap`)
  if (pages.length === 0) {
    pages = await fetchCommons(searchTerm)
  }

  const queryTokens = query
    .toLowerCase()
    .split(/\s+/)
    .filter((t) => t.length >= 2)

  const seenUrls = new Set()
  const results = []

  for (const p of pages) {
    const info = p?.imageinfo?.[0]
    if (!info) continue
    const mime = String(info.mime ?? '')
    if (!/^image\/(jpeg|png|webp)$/i.test(mime)) continue
    const thumbUrl = info.thumburl || info.url
    if (!thumbUrl || seenUrls.has(thumbUrl)) continue

    const rawTitle = String(p.title ?? '').replace(/^File:/i, '').replace(/\.[^.]+$/, '')
    const desc = String(info.extmetadata?.ImageDescription?.value ?? '')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
    const hay = `${rawTitle} ${desc}`.toLowerCase()

    // Relevance gate: at least one core query token must appear in title or description
    if (queryTokens.length > 0 && !queryTokens.some((t) => hay.includes(t))) {
      continue
    }

    seenUrls.add(thumbUrl)
    const artist = String(info.extmetadata?.Artist?.value ?? 'Wikimedia Commons')
      .replace(/<[^>]+>/g, '')
      .trim()
      .slice(0, 60)

    results.push({
      id: `web-${p.pageid ?? results.length}`,
      title: rawTitle.slice(0, 80),
      url: thumbUrl,
      fullUrl: info.url || thumbUrl,
      source: `Wikimedia · ${artist || 'Commons'}`,
      sourceUrl: info.descriptionurl || '',
      date: String(info.extmetadata?.DateTimeOriginal?.value ?? '').slice(0, 10) || undefined,
      tags: detectTags(hay),
    })
    if (results.length >= limit) break
  }

  // Fallback to Wikipedia page media-list when Commons search is rate-limited or sparse
  if (results.length < 4) {
    try {
      const slug = encodeURIComponent(query.trim().replace(/\s+/g, '_'))
      const mRes = await fetch(`https://en.wikipedia.org/api/rest_v1/page/media-list/${slug}`, {
        headers: { 'User-Agent': 'JarvisHUD/1.0 (https://github.com/jarvis-local; jarvis@localhost)' },
        signal: AbortSignal.timeout(4000),
      })
      if (mRes.ok) {
        const mData = await mRes.json()
        for (const item of mData?.items ?? []) {
          if (item.type !== 'image') continue
          const src = item.srcset?.[item.srcset.length - 1]?.src || item.srcset?.[0]?.src
          if (!src) continue
          const imgUrl = src.startsWith('//') ? `https:${src}` : src
          if (!/\.(jpe?g|png|webp)(?:\?|$)/i.test(imgUrl)) continue
          if (seenUrls.has(imgUrl)) continue
          seenUrls.add(imgUrl)
          const title = String(item.title ?? '').replace(/^File:/i, '').replace(/\.[^.]+$/, '') || query
          const caption = String(item.caption?.text ?? '').trim()
          results.push({
            id: `wiki-${results.length}`,
            title: (caption || title).slice(0, 80),
            url: imgUrl,
            fullUrl: imgUrl,
            source: 'Wikipedia · Media',
            sourceUrl: `https://en.wikipedia.org/wiki/${slug}`,
            tags: detectTags(`${title} ${caption} ${query}`),
          })
          if (results.length >= limit) break
        }
      }
    } catch {
      /* ignore fallback error */
    }
  }

  return results
}

export function filterGalleryItems(items, filter, subterm = '') {
  if ((!filter || filter === 'all') && !subterm) return items
  if (filter === 'recent') {
    return [...items].sort((a, b) => (b.mtimeMs ?? 0) - (a.mtimeMs ?? 0))
  }
  const term = subterm ? subterm.toLowerCase() : ''
  const words = FILTER_KEYWORDS[filter] ?? []
  const filtered = items.filter((item) => {
    const hay = `${item.title} ${item.source} ${(item.tags ?? []).join(' ')}`.toLowerCase()
    if (term) return hay.includes(term)
    return (item.tags ?? []).includes(filter) || words.some((w) => hay.includes(w))
  })
  return filtered
}

export async function saveOrApplyGalleryImage(item, action) {
  const downloads = join(getHome(), 'Downloads')
  mkdirSync(downloads, { recursive: true })
  const safeName = (item.title || 'jarvis-image').replace(/[^a-z0-9._-]+/gi, '_')
  const dest = join(downloads, `${safeName}.jpg`)

  if (item.localPath && existsSync(item.localPath)) {
    if (action === 'download') {
      copyFileSync(item.localPath, dest)
      return dest
    }
    if (action === 'wallpaper') {
      await execFileAsync('osascript', [
        '-e',
        `tell application "System Events" to tell every desktop to set picture to "${item.localPath.replace(/"/g, '\\"')}"`,
      ])
      return item.localPath
    }
  }

  const res = await fetch(item.fullUrl || item.url, {
    headers: { 'User-Agent': 'JarvisHUD/1.0' },
    signal: AbortSignal.timeout(8000),
  })
  if (!res.ok) throw new Error('Failed to fetch image')
  const buf = Buffer.from(await res.arrayBuffer())
  writeFileSync(dest, buf)

  if (action === 'wallpaper') {
    await execFileAsync('osascript', [
      '-e',
      `tell application "System Events" to tell every desktop to set picture to "${dest.replace(/"/g, '\\"')}"`,
    ])
  }
  return dest
}

export function buildGalleryCard({
  requestId,
  query,
  items,
  source,
  activeFilter = 'all',
  selectedIndex = null,
  slideshow = false,
  summary = '',
}) {
  return {
    requestId,
    cardType: 'general',
    visualType: 'gallery',
    title: query,
    subtitle: `${items.length} ${source === 'personal' ? 'My Photos' : 'Web'} pictures`,
    facts: [],
    summary: summary || `Showing ${items.length} ${source === 'personal' ? 'personal' : 'web'} pictures for ${query}.`,
    gallery: {
      query,
      source,
      activeFilter,
      selectedIndex,
      slideshow,
      items: items.slice(0, 12),
    },
  }
}
