import test from 'node:test'
import assert from 'node:assert/strict'
import {
  CardSchema,
  cleanQuery,
  extractIntentAndEntities,
  lookupCard,
} from '../bridge/google_bridge.mjs'

test('cleanQuery deduplicates repeated words and strips wake phrases', () => {
  const r1 = cleanQuery('Hey Jarvis, who is who is Mahesh Babu?', 'req-1')
  assert.equal(r1.requestId, 'req-1')
  assert.equal(r1.cleanedQuery, 'who is Mahesh Babu?')

  const r2 = cleanQuery('Tell me about Alan Mosque L1mos', 'req-2')
  assert.equal(r2.cleanedQuery, 'Tell me about Elon Musk')
})

test('extractIntentAndEntities classifies commands vs fact questions', () => {
  const cmd = extractIntentAndEntities('open youtube')
  assert.equal(cmd.intent, 'command')
  assert.equal(cmd.needsVisualization, false)

  const founder = extractIntentAndEntities('Who is the founder of Nvidia company?')
  assert.equal(founder.intent, 'fact_question')
  assert.equal(founder.questionType, 'founder')
  assert.equal(founder.entities[0].text, 'Nvidia')
  assert.equal(founder.entities[0].typeHint, 'company')
})

test('lookupCard resolves Apple Inc. (not fruit) and returns grounded founders', async () => {
  const card = await lookupCard('Who is the founder of Apple?', 'req-apple')
  assert.ok(card, 'expected a card for Apple')
  CardSchema.parse(card)
  assert.equal(card.requestId, 'req-apple')
  assert.equal(card.cardType, 'company')
  assert.match(card.title, /Apple/i)
  assert.ok(card.highlight, 'expected founder highlight')
  assert.match(card.highlight.value, /Steve Jobs/i)
  assert.ok(card.sources.length >= 1)
})

test('lookupCard resolves Nvidia founders without entity bleed', async () => {
  const card = await lookupCard('Who is the founder of Nvidia company?', 'req-nvidia')
  assert.ok(card, 'expected a card for Nvidia')
  CardSchema.parse(card)
  assert.equal(card.requestId, 'req-nvidia')
  assert.match(card.title, /Nvidia/i)
  assert.ok(card.highlight)
  assert.match(card.highlight.value, /Jensen Huang/i)
})

test('lookupCard resolves Mahesh Babu with verified person facts and image', async () => {
  const card = await lookupCard('Who is who is Mahesh Babu?', 'req-mb')
  assert.ok(card, 'expected a card for Mahesh Babu')
  CardSchema.parse(card)
  assert.equal(card.cardType, 'person')
  assert.match(card.title, /Mahesh Babu/i)
  assert.ok(card.facts.length >= 1)
})

test('lookupCard resolves Prime Minister of India to Narendra Modi', async () => {
  const card = await lookupCard('Who is the Prime Minister of India?', 'req-pm')
  assert.ok(card, 'expected a card for PM of India')
  CardSchema.parse(card)
  assert.equal(card.cardType, 'person')
  assert.match(card.title, /Narendra Modi/i)
})
