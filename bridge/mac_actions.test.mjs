import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  findMacTarget,
  parseMacAction,
  refreshMacIndex,
  resetAliases,
  resolvePendingMacConfirm,
  runMacAction,
} from './mac_actions.mjs'

test('parseMacAction detects find, open, reveal, delete, system, and Tanglish intents', () => {
  const sendFolder = parseMacAction('Send me the daily report folder in my Mac.')
  assert.equal(sendFolder?.kind, 'find')
  assert.equal(sendFolder?.target, 'daily report')
  assert.equal(sendFolder?.wantFolder, true)
  assert.equal(sendFolder?.explicitMacHint, true)

  const tanglishOpen = parseMacAction('projects folder open chey')
  assert.equal(tanglishOpen?.kind, 'open')
  assert.equal(tanglishOpen?.target, 'projects')
  assert.equal(tanglishOpen?.wantFolder, true)

  const tanglishDownloads = parseMacAction('downloads open chey')
  assert.equal(tanglishDownloads?.kind, 'open')
  assert.equal(tanglishDownloads?.target, 'downloads')

  const tanglishBattery = parseMacAction('battery entha undi')
  assert.equal(tanglishBattery?.kind, 'system')
  assert.equal(tanglishBattery?.metric, 'battery')

  const tanglishSpace = parseMacAction('space entha undi')
  assert.equal(tanglishSpace?.kind, 'system')
  assert.equal(tanglishSpace?.metric, 'storage')

  const openIt = parseMacAction('open it')
  assert.equal(openIt?.kind, 'open_last')
  assert.equal(openIt?.reveal, false)

  const showFinder = parseMacAction('show it in finder')
  assert.equal(showFinder?.kind, 'open_last')
  assert.equal(showFinder?.reveal, true)

  const openApp = parseMacAction('Open WhatsApp.')
  assert.equal(openApp?.kind, 'open')
  assert.equal(openApp?.target, 'WhatsApp')

  const compoundApp = parseMacAction('Open WhatsApp and text hi to Akhil bro PG.')
  assert.equal(compoundApp?.kind, 'whatsapp_send')
  assert.equal(compoundApp?.target, 'Akhil bro PG')
  assert.equal(compoundApp?.message, 'hi')

  const waSend = parseMacAction('Send hi to Feroz in WhatsApp.')
  assert.equal(waSend?.kind, 'whatsapp_send')
  assert.equal(waSend?.target, 'Feroz')
  assert.equal(waSend?.message, 'hi')

  const contact = parseMacAction('Show me Akhil bro PG Mobile number.')
  assert.equal(contact?.kind, 'contact')
  assert.equal(contact?.target, 'Akhil bro PG')

  assert.equal(parseMacAction('Who is Mahesh Babu?'), null)
  assert.equal(parseMacAction('Find out who founded Apple'), null)
  assert.equal(parseMacAction('Show me a diagram of RAG'), null)
})

test('Confirm-before-open, alias learning, exact open, Trash-only delete, and Tanglish', async () => {
  const fakeHome = mkdtempSync(join(tmpdir(), 'jarvis-mac-test-'))
  const fakeTrash = join(fakeHome, '.Trash')
  const prevHome = process.env.JARVIS_MAC_HOME
  const prevTrash = process.env.JARVIS_MAC_TRASH
  const prevIdx = process.env.JARVIS_MAC_INDEX_PATH
  const prevDry = process.env.JARVIS_MAC_DRY_RUN

  process.env.JARVIS_MAC_HOME = fakeHome
  process.env.JARVIS_MAC_TRASH = fakeTrash
  process.env.JARVIS_MAC_INDEX_PATH = join(fakeHome, '.jarvis', 'mac_index.json')
  process.env.JARVIS_MAC_DRY_RUN = '1'

  try {
    const docsProjects = join(fakeHome, 'Documents', 'Projects')
    const deskProject = join(fakeHome, 'Desktop', 'Project')
    const dlProjectsOld = join(fakeHome, 'Downloads', 'projects-old')
    mkdirSync(docsProjects, { recursive: true })
    mkdirSync(deskProject, { recursive: true })
    mkdirSync(dlProjectsOld, { recursive: true })
    refreshMacIndex(true)
    resetAliases()

    const sessionCtx = { turns: [], pendingMacConfirm: null, lastFoundPath: null }

    // 1. Ambiguous "Open projects folder" -> must ask confirmation with 3 choices
    const openAmb = await runMacAction(
      parseMacAction('Open projects folder'),
      sessionCtx,
      'req1',
    )
    assert.ok(sessionCtx.pendingMacConfirm, 'should require confirmation')
    assert.equal(sessionCtx.pendingMacConfirm.choices.length, 3)
    assert.match(openAmb.answer, /3 similar matches/i)
    assert.equal(openAmb.card.followUps.length, 4)

    // 2. Pick "Documents one" -> opens and learns alias
    const picked = await resolvePendingMacConfirm('Documents one', sessionCtx, 'req2')
    assert.equal(sessionCtx.pendingMacConfirm, null)
    assert.match(picked.answer, /Opening Projects from Documents/i)

    // 3. Repeat (and Tanglish) -> prefers learned pick immediately without prompting
    const repeat = await runMacAction(
      parseMacAction('projects folder open chey'),
      sessionCtx,
      'req3',
    )
    assert.equal(sessionCtx.pendingMacConfirm, null)
    assert.match(repeat.answer, /Opening Projects/i)

    // 4. Exact "Open Downloads" -> opens instantly
    const openDl = await runMacAction(
      parseMacAction('Open Downloads'),
      sessionCtx,
      'req4',
    )
    assert.equal(sessionCtx.pendingMacConfirm, null)
    assert.match(openDl.answer, /Opening Downloads/i)

    // 5. Destructive "Delete projects-old" -> confirms exact path, Trash only after "yes"
    const delAsk = await runMacAction(
      parseMacAction('Delete projects-old'),
      sessionCtx,
      'req5',
    )
    assert.ok(sessionCtx.pendingMacConfirm)
    assert.equal(sessionCtx.pendingMacConfirm.kind, 'delete')
    assert.match(delAsk.answer, /Trash/i)
    assert.ok(existsSync(dlProjectsOld), 'must not delete before confirmation')

    const delYes = await resolvePendingMacConfirm('yes', sessionCtx, 'req6')
    assert.match(delYes.answer, /Moved projects-old to Trash/i)
    assert.ok(!existsSync(dlProjectsOld), 'original path moved')
    assert.ok(existsSync(join(fakeTrash, 'projects-old')), 'present in Trash')

    // 6. Missing resume -> honestly says not found
    const missing = await runMacAction(
      parseMacAction('Where is my resume in my Mac?'),
      sessionCtx,
      'req7',
    )
    assert.match(missing.answer, /couldn't find resume/i)
  } finally {
    if (prevHome === undefined) delete process.env.JARVIS_MAC_HOME
    else process.env.JARVIS_MAC_HOME = prevHome
    if (prevTrash === undefined) delete process.env.JARVIS_MAC_TRASH
    else process.env.JARVIS_MAC_TRASH = prevTrash
    if (prevIdx === undefined) delete process.env.JARVIS_MAC_INDEX_PATH
    else process.env.JARVIS_MAC_INDEX_PATH = prevIdx
    if (prevDry === undefined) delete process.env.JARVIS_MAC_DRY_RUN
    else process.env.JARVIS_MAC_DRY_RUN = prevDry
    rmSync(fakeHome, { recursive: true, force: true })
  }
})

test('findMacTarget locates known home folders quickly', async () => {
  const hits = await findMacTarget('downloads', { wantFolder: true })
  assert.ok(hits.length >= 1)
  assert.equal(hits[0].name.toLowerCase(), 'downloads')
  assert.equal(hits[0].isDir, true)
})
