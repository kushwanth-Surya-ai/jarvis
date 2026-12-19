import test from 'node:test'
import assert from 'node:assert/strict'
import {
  generateFollowUpChips,
  resolvePronouns,
  routeTier0,
} from '../bridge/router.mjs'
import { lookupCard } from '../bridge/google_bridge.mjs'

test('Tier 0 router handles greetings, time, date, math, and recap in <50ms', () => {
  const t0 = performance.now()
  const greet = routeTier0('Hey Jarvis')
  const time = routeTier0('What time is it?')
  const date = routeTier0("What is today's date?")
  const math = routeTier0('What is 25 * 4?')
  const recap = routeTier0('What did we discuss?', {
    turns: [
      { role: 'user', text: 'Who is Elon Musk?' },
      { role: 'jarvis', text: 'Elon Musk is CEO of Tesla.' },
    ],
    activeEntity: null,
  })
  const elapsed = performance.now() - t0

  assert.equal(greet?.tier, 0)
  assert.match(time?.answer ?? '', /It is /i)
  assert.match(date?.answer ?? '', /Today is /i)
  assert.equal(math?.answer, 'That is 100, sir.')
  assert.match(recap?.answer ?? '', /Elon Musk/i)
  assert.equal(routeTier0('Who is the founder of Nvidia?'), null)
  assert.ok(elapsed < 50, `expected <50ms, got ${elapsed}ms`)
})

test('resolvePronouns binds follow-up pronouns to activeEntity', () => {
  const active = { name: 'Mahesh Babu', type: 'person' }
  assert.equal(resolvePronouns('When was he born?', active), 'When was Mahesh Babu born?')
  assert.equal(resolvePronouns('Show his photo', active), "Show Mahesh Babu's photo")
  assert.equal(resolvePronouns('Who is Prabhas?', active), 'Who is Prabhas?')
})

test('generateFollowUpChips produces contextual chips per cardType', () => {
  const coChips = generateFollowUpChips({
    title: 'NVIDIA',
    cardType: 'company',
    highlight: { label: 'FOUNDERS', value: 'Jensen Huang' },
  })
  assert.ok(coChips.length >= 2)
  assert.ok(!coChips.some((c) => /founded NVIDIA\?/i.test(c)))
  assert.ok(coChips.some((c) => /CEO/i.test(c)))

  const personChips = generateFollowUpChips({
    title: 'Prabhas',
    cardType: 'person',
  })
  assert.equal(personChips.length, 3)
  assert.match(personChips[0], /Prabhas/)
})

test('lookupCard attaches followUps and serves repeat queries from cache fast', async () => {
  const first = await lookupCard('Who is the founder of Nvidia company?', 'req-cache-1')
  assert.ok(first)
  assert.ok(Array.isArray(first.followUps) && first.followUps.length > 0)

  const t0 = performance.now()
  const second = await lookupCard('Who is the founder of Nvidia company?', 'req-cache-2')
  const ms = performance.now() - t0
  assert.equal(second?.requestId, 'req-cache-2')
  assert.ok(ms < 50, `expected cached lookup <50ms, got ${ms}ms`)
})
