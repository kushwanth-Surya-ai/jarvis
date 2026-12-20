import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  parseContactsCommand,
  redactPhone,
  resolvePendingContactsConfirm,
  runContactsCommand,
} from './contacts.mjs'

function createMockStore(contacts, aliasPath) {
  const copied = []
  const openedUrls = []
  const deleted = []
  return {
    aliasPath,
    copied,
    openedUrls,
    deleted,
    async getStatus() {
      return { ok: true, status: 'authorized', contacts: [] }
    },
    async listContacts() {
      return { ok: true, status: 'authorized', contacts }
    },
    async addContact({ name }) {
      return { ok: true, status: 'created', message: `Saved ${name}`, contacts: [] }
    },
    async updateContactPhone({ id }) {
      return { ok: true, status: 'updated', message: `Updated ${id}`, contacts: [] }
    },
    async deleteContact({ id }) {
      deleted.push(id)
      return { ok: true, status: 'deleted', message: 'Deleted', contacts: [] }
    },
    async copyText(text) {
      copied.push(text)
    },
    async openUrl(url) {
      openedUrls.push(url)
    },
    async openContactsApp() {},
    isWhatsAppInstalled() {
      return true
    },
  }
}

const SAMPLE_CONTACTS = [
  {
    id: 'c-me',
    fullName: 'Kushwanth',
    givenName: 'Kushwanth',
    familyName: '',
    nickname: '',
    organization: '',
    jobTitle: '',
    phones: [{ label: 'mobile', value: '+1-555-0100' }],
    emails: [],
    addresses: [],
    relations: [{ label: 'mother', value: 'Lakshmi Devi' }],
    birthday: null,
    birthdayDaysUntil: null,
    note: null,
    thumbnailBase64: null,
    isMe: true,
  },
  {
    id: 'c-mom',
    fullName: 'Lakshmi Devi',
    givenName: 'Lakshmi',
    familyName: 'Devi',
    nickname: 'Mom',
    organization: '',
    jobTitle: '',
    phones: [{ label: 'mobile', value: '+1-555-0101' }],
    emails: [{ label: 'home', value: 'mom@example.test' }],
    addresses: [{ label: 'home', formatted: '123 Maple St', street: '123 Maple St', city: 'Hyderabad', state: 'TS', postalCode: '500001', country: 'IN' }],
    relations: [{ label: 'mother', value: 'Kushwanth' }],
    birthday: 'May 12',
    birthdayDaysUntil: 14,
    note: 'Prefers evening calls',
    thumbnailBase64: null,
    isMe: false,
  },
  {
    id: 'c-akhil-1',
    fullName: 'Akhil Reddy',
    givenName: 'Akhil',
    familyName: 'Reddy',
    nickname: '',
    organization: 'Work',
    jobTitle: '',
    phones: [{ label: 'work', value: '+1-555-0102' }],
    emails: [],
    addresses: [],
    relations: [],
    birthday: null,
    birthdayDaysUntil: null,
    note: null,
    thumbnailBase64: null,
    isMe: false,
  },
  {
    id: 'c-akhil-2',
    fullName: 'Akhil Sharma',
    givenName: 'Akhil',
    familyName: 'Sharma',
    nickname: '',
    organization: 'College',
    jobTitle: '',
    phones: [{ label: 'mobile', value: '+1-555-0103' }],
    emails: [],
    addresses: [],
    relations: [],
    birthday: null,
    birthdayDaysUntil: null,
    note: null,
    thumbnailBase64: null,
    isMe: false,
  },
  {
    id: 'c-tanuj',
    fullName: 'Tanuj Kumar',
    givenName: 'Tanuj',
    familyName: 'Kumar',
    nickname: '',
    organization: '',
    jobTitle: '',
    phones: [{ label: 'mobile', value: '+1-555-0104' }],
    emails: [],
    addresses: [],
    relations: [],
    birthday: null,
    birthdayDaysUntil: null,
    note: null,
    thumbnailBase64: null,
    isMe: false,
  },
]

test('1. Show me Mom phone number returns correct contact card without speaking digits aloud', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'jarvis-contacts-'))
  try {
    const store = createMockStore(SAMPLE_CONTACTS, join(dir, 'aliases.json'))
    const sessionCtx = { turns: [], activeContact: null, pendingContactsConfirm: null }
    const cmd = parseContactsCommand("Show me Mom's phone number", false)
    assert.equal(cmd?.kind, 'lookup')

    const res = await runContactsCommand(cmd, sessionCtx, 'req-1', store)
    assert.equal(res?.card?.visualType, 'contact')
    assert.equal(res?.card?.contact?.fullName, 'Lakshmi Devi')
    assert.equal(res?.card?.contact?.primaryPhone, '+1-555-0101')
    // Privacy: voice answer must NOT read digits aloud by default
    assert.equal(/\d{4}/.test(res?.answer ?? ''), false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('2. Ambiguous name shows choice cards and learns alias on pick', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'jarvis-contacts-'))
  try {
    const store = createMockStore(SAMPLE_CONTACTS, join(dir, 'aliases.json'))
    const sessionCtx = { turns: [], activeContact: null, pendingContactsConfirm: null }
    const cmd = parseContactsCommand("Show me Akhil's phone number", false)
    const res = await runContactsCommand(cmd, sessionCtx, 'req-2', store)

    assert.equal(res?.card?.visualType, 'contact_list')
    assert.ok(sessionCtx.pendingContactsConfirm)
    assert.equal(sessionCtx.pendingContactsConfirm.kind, 'disambiguate')

    const picked = await resolvePendingContactsConfirm('first one', sessionCtx, 'req-2b', store)
    assert.equal(picked?.card?.visualType, 'contact')
    assert.equal(picked?.card?.contact?.fullName, 'Akhil Reddy')

    // Subsequent lookup uses learned alias without disambiguation
    const again = await runContactsCommand(parseContactsCommand("Show me Akhil's number", false), sessionCtx, 'req-2c', store)
    assert.equal(again?.card?.visualType, 'contact')
    assert.equal(again?.card?.contact?.fullName, 'Akhil Reddy')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('3. Copy number works on active contact', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'jarvis-contacts-'))
  try {
    const store = createMockStore(SAMPLE_CONTACTS, join(dir, 'aliases.json'))
    const sessionCtx = { turns: [], activeContact: SAMPLE_CONTACTS[1], pendingContactsConfirm: null }
    const cmd = parseContactsCommand('copy number', true)
    assert.equal(cmd?.kind, 'copy_number')

    const res = await runContactsCommand(cmd, sessionCtx, 'req-3', store)
    assert.equal(store.copied[0], '+1-555-0101')
    assert.match(res?.answer ?? '', /copied/i)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('4. Call her confirms before dialing', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'jarvis-contacts-'))
  try {
    const store = createMockStore(SAMPLE_CONTACTS, join(dir, 'aliases.json'))
    const sessionCtx = { turns: [], activeContact: SAMPLE_CONTACTS[1], pendingContactsConfirm: null }
    const cmd = parseContactsCommand('call her', true)
    const askConfirm = await runContactsCommand(cmd, sessionCtx, 'req-4', store)

    assert.equal(store.openedUrls.length, 0, 'must not dial before confirmation')
    assert.equal(sessionCtx.pendingContactsConfirm?.kind, 'call')
    assert.match(askConfirm?.answer ?? '', /confirm/i)

    const confirmed = await resolvePendingContactsConfirm('yes', sessionCtx, 'req-4b', store)
    assert.equal(store.openedUrls.length, 1)
    assert.match(store.openedUrls[0], /^facetime-audio:\/\//)
    assert.match(confirmed?.answer ?? '', /Calling Lakshmi Devi/i)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('5. Unknown name returns honest not-found without inventing numbers', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'jarvis-contacts-'))
  try {
    const store = createMockStore(SAMPLE_CONTACTS, join(dir, 'aliases.json'))
    const sessionCtx = { turns: [], activeContact: null, pendingContactsConfirm: null }
    const cmd = parseContactsCommand("Show me Zaphod's phone number", false)
    const res = await runContactsCommand(cmd, sessionCtx, 'req-5', store)

    assert.match(res?.answer ?? '', /couldn't find Zaphod/i)
    assert.equal(res?.card?.visualType, 'none')
    assert.equal(res?.card?.contact, undefined)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('6. Tanglish lookup and fuzzy Tanglish call with confirmation work', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'jarvis-contacts-'))
  try {
    const store = createMockStore(SAMPLE_CONTACTS, join(dir, 'aliases.json'))
    const sessionCtx = { turns: [], activeContact: null, pendingContactsConfirm: null }

    const lookupCmd = parseContactsCommand('Amma number chupinchu', false)
    assert.equal(lookupCmd?.kind, 'lookup')
    const lookupRes = await runContactsCommand(lookupCmd, sessionCtx, 'req-6a', store)
    assert.equal(lookupRes?.card?.contact?.fullName, 'Lakshmi Devi')

    // Fuzzy speech error: Thanuj -> Tanuj Kumar
    const callCmd = parseContactsCommand('Thanuj ki call chey', true)
    assert.equal(callCmd?.kind, 'call')
    const callRes = await runContactsCommand(callCmd, sessionCtx, 'req-6b', store)
    assert.equal(sessionCtx.pendingContactsConfirm?.kind, 'call')
    assert.match(callRes?.answer ?? '', /Tanuj Kumar/)
    assert.equal(store.openedUrls.length, 0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('7. Delete requires two confirmations and redactPhone masks middle digits', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'jarvis-contacts-'))
  try {
    const store = createMockStore(SAMPLE_CONTACTS, join(dir, 'aliases.json'))
    const sessionCtx = { turns: [], activeContact: null, pendingContactsConfirm: null }

    assert.equal(redactPhone('+91 98765 43210'), '+91***10')

    const delCmd = parseContactsCommand('delete contact Tanuj Kumar', false)
    await runContactsCommand(delCmd, sessionCtx, 'req-7a', store)
    assert.equal(sessionCtx.pendingContactsConfirm?.step, 1)

    const step2 = await resolvePendingContactsConfirm('yes', sessionCtx, 'req-7b', store)
    assert.equal(sessionCtx.pendingContactsConfirm?.step, 2)
    assert.equal(store.deleted.length, 0)
    assert.match(step2?.answer ?? '', /Second confirmation/i)

    await resolvePendingContactsConfirm('yes', sessionCtx, 'req-7c', store)
    assert.deepEqual(store.deleted, ['c-tanuj'])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
