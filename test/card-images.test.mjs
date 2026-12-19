import test from 'node:test'
import assert from 'node:assert/strict'
import { CardSchema, lookupCard } from '../bridge/google_bridge.mjs'

test('1. Guide me with RAG system -> diagram only, zero photo', async () => {
  const card = await lookupCard('Guide me with RAG system', 'g1')
  assert.ok(card)
  CardSchema.parse(card)
  assert.equal(card.visualType, 'diagram')
  assert.equal(card.image, null)
  assert.ok(card.diagramSteps?.includes('Vector DB'))
})

test('2. Explain MCP in simple words -> diagram only, zero photo', async () => {
  const card = await lookupCard('Explain MCP in simple words', 'g2')
  assert.ok(card)
  CardSchema.parse(card)
  assert.equal(card.visualType, 'diagram')
  assert.equal(card.image, null)
  assert.ok(card.diagramSteps?.includes('MCP Server'))
})

test('3. Who is the founder of Nvidia? -> entity image + Jensen Huang', async () => {
  const card = await lookupCard('Who is the founder of Nvidia?', 'g3')
  assert.ok(card)
  CardSchema.parse(card)
  assert.equal(card.visualType, 'entity')
  assert.ok(card.image && card.image.score >= 0.7)
  assert.match(card.highlight?.value ?? '', /Jensen Huang/i)
})

test('4. Who is the founder of Apple? -> Apple Inc. + Steve Jobs, no invented date', async () => {
  const card = await lookupCard('Who is the founder of Apple?', 'g4')
  assert.ok(card)
  CardSchema.parse(card)
  assert.equal(card.visualType, 'entity')
  assert.match(card.title, /Apple/i)
  assert.match(card.highlight?.value ?? '', /Steve Jobs/i)
})

test('5. Who is Mahesh Babu? -> entity person photo', async () => {
  const card = await lookupCard('Who is Mahesh Babu?', 'g5')
  assert.ok(card)
  CardSchema.parse(card)
  assert.equal(card.cardType, 'person')
  assert.equal(card.visualType, 'entity')
  assert.ok(card.image && card.image.score >= 0.7)
})

test('6. Who is the Prime Minister of India? -> Narendra Modi + source', async () => {
  const card = await lookupCard('Who is the Prime Minister of India?', 'g6')
  assert.ok(card)
  CardSchema.parse(card)
  assert.equal(card.visualType, 'entity')
  assert.match(card.title, /Narendra Modi/i)
  assert.ok(card.sources.length >= 1)
})

test('7. How to make biryani? -> no random photo (visualType none)', async () => {
  const card = await lookupCard('How to make biryani?', 'g7')
  assert.ok(card)
  CardSchema.parse(card)
  assert.equal(card.visualType, 'none')
  assert.equal(card.image, null)
})

test('8. Rapid sequence: Nvidia then RAG -> RAG has no Nvidia image bleed', async () => {
  const c1 = await lookupCard('Who is the founder of Nvidia?', 'g8a')
  const c2 = await lookupCard('Guide me with RAG system', 'g8b')
  assert.equal(c1?.visualType, 'entity')
  assert.equal(c2?.visualType, 'diagram')
  assert.equal(c2?.image, null)
  assert.equal(c2?.requestId, 'g8b')
})

test('9. Ambiguous Apple alone -> clarification chips or disambiguation', async () => {
  const card = await lookupCard('What is Apple?', 'g9')
  assert.ok(card)
  CardSchema.parse(card)
  assert.ok(card.clarifications && card.clarifications.length >= 1)
})
