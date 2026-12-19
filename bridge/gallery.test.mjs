import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  filterGalleryItems,
  parseGalleryCommand,
  searchPersonalPhotos,
  searchWebGallery,
} from './gallery.mjs'

test('parseGalleryCommand handles show, filter, navigate, personal, visual answer, and Tanglish', () => {
  const showBlr = parseGalleryCommand('Show me some Bangalore pictures')
  assert.equal(showBlr?.kind, 'gallery_show')
  assert.equal(showBlr?.query, 'Bangalore')
  assert.equal(showBlr?.personalOnly, false)

  const myBlr = parseGalleryCommand('my Bangalore pictures')
  assert.equal(myBlr?.kind, 'gallery_show')
  assert.equal(myBlr?.query, 'Bangalore')
  assert.equal(myBlr?.personalOnly, true)

  const tanglish = parseGalleryCommand('Paris photos chupinchu')
  assert.equal(tanglish?.kind, 'gallery_show')
  assert.equal(tanglish?.query, 'Paris')

  const instead = parseGalleryCommand('show Paris instead', true)
  assert.equal(instead?.kind, 'gallery_show')
  assert.equal(instead?.query, 'Paris')

  const night = parseGalleryCommand('only night ones', true)
  assert.equal(night?.kind, 'gallery_filter')
  assert.equal(night?.filter, 'night')

  const third = parseGalleryCommand('open the third one', true)
  assert.equal(third?.kind, 'gallery_open_index')
  assert.equal(third?.index, 2)

  const slide = parseGalleryCommand('slideshow', true)
  assert.equal(slide?.kind, 'gallery_control')
  assert.equal(slide?.action, 'slideshow')

  const stop = parseGalleryCommand('stop', true)
  assert.equal(stop?.kind, 'gallery_control')
  assert.equal(stop?.action, 'stop')

  const choco = parseGalleryCommand('show me what is dark chocolate')
  assert.equal(choco?.kind, 'visual_answer')
  assert.equal(choco?.query, 'dark chocolate')

  const tanglishChoco = parseGalleryCommand('Dark chocolate ante enti, chupinchu')
  assert.equal(tanglishChoco?.kind, 'visual_answer')
  assert.equal(tanglishChoco?.query, 'Dark chocolate')
})

test('searchPersonalPhotos finds matching local photos and returns empty on miss', () => {
  const dir = mkdtempSync(join(tmpdir(), 'jarvis-pics-'))
  const prev = process.env.JARVIS_PICTURES_DIR
  process.env.JARVIS_PICTURES_DIR = dir
  try {
    mkdirSync(join(dir, 'Bangalore'), { recursive: true })
    writeFileSync(join(dir, 'Bangalore', 'lalbagh-night.jpg'), 'fake')
    const hits = searchPersonalPhotos('Bangalore')
    assert.equal(hits.length, 1)
    assert.equal(hits[0].source, 'My Photos')
    assert.ok(hits[0].tags.includes('night'))

    const miss = searchPersonalPhotos('Paris')
    assert.equal(miss.length, 0)
  } finally {
    if (prev === undefined) delete process.env.JARVIS_PICTURES_DIR
    else process.env.JARVIS_PICTURES_DIR = prev
    rmSync(dir, { recursive: true, force: true })
  }
})

test('filterGalleryItems filters by night tag', () => {
  const items = [
    { id: '1', title: 'Bangalore Palace', source: 'Web', tags: ['places'] },
    { id: '2', title: 'Bangalore skyline night lights', source: 'Web', tags: ['night'] },
  ]
  const night = filterGalleryItems(items, 'night')
  assert.equal(night.length, 1)
  assert.equal(night[0].id, '2')
})

test('searchWebGallery returns relevance-gated Wikimedia images with credits', async () => {
  const items = await searchWebGallery('Bangalore', { limit: 8 })
  assert.ok(items.length >= 1, 'expected at least 1 web image for Bangalore')
  for (const it of items) {
    assert.ok(it.url.startsWith('http'))
    assert.ok(it.source.length > 0)
  }
})
