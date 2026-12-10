// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-MED10 (plan.md, M20; ADR 0025 §4, §5 and §7), sealed stores: `encrypted` seals a conversation
// input of parts and a journal entry's tool content whole, and opens them to the same parts; a
// text exchange is sealed as before. Test keys are generated at run time.
import {
  type ContentPart,
  type JsonValue,
  type RunInput,
  type Tool,
  toolContent,
} from '@lugos/core'
import { createApprovals, memoryApprovalStore, memoryRunStore } from '@lugos/hitl'
import { memoryConversationStore, sequentialIds } from '@lugos/testing'
import { describe, expect, it } from 'vitest'
import { auditedAgent, encrypted, type KeyRing } from '../../src/index.ts'
import { callTurn, collect, LEASE_MS, movableClock, scripted, textTurn } from '../support/runs.ts'

const PNG_DATA =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='
const PDF_DATA = 'JVBERi0xLjQK'
const SIGNED = 'https://images.example.test/scan.webp?sig=SIGNED-SECRET'
const INPUT: readonly ContentPart[] = [
  { type: 'text', text: 'Read this scan.' },
  { type: 'image', mediaType: 'image/webp', url: SIGNED },
  { type: 'file', mediaType: 'application/pdf', filename: 'order.pdf', data: PDF_DATA },
]
const CONTENT: readonly ContentPart[] = [
  { type: 'text', text: 'Page 1 of the order.' },
  { type: 'image', mediaType: 'image/png', data: PNG_DATA },
]
const FORBIDDEN = [PNG_DATA, PDF_DATA, SIGNED, 'SIGNED-SECRET', 'Page 1 of the order']

describe('encrypted stores with media', () => {
  it('FR-MED10: given encrypted stores and a durable run, audited, whose input holds an image URL and a PDF and whose tool returns tool content, when the run ends and the stores are read, then the sealed conversation and journal hold no payload in clear and open to the same parts, and a text exchange is sealed and opened as before', async () => {
    const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, [
      'encrypt',
      'decrypt',
    ])
    const keys: KeyRing = { current: () => ({ id: 'k1', key }), byId: () => key }
    const clock = movableClock(1_000)
    const inner = {
      runs: memoryRunStore<JsonValue>({ clock }),
      approvals: memoryApprovalStore<JsonValue, JsonValue>({ clock }),
      conversations: memoryConversationStore({ clock }),
    }
    const runs = encrypted(inner.runs, { keys })
    const conversations = encrypted(inner.conversations, { keys })
    const desk = createApprovals({
      store: encrypted(inner.approvals, { keys }),
      clock,
      runs: { store: runs, ids: sequentialIds('lease-'), leaseMs: LEASE_MS },
    })
    const scan: Tool = {
      name: 'scan',
      description: 'Scans an order.',
      inputSchema: { type: 'object' },
      // An external tool call is journaled, its outcome with it.
      effect: 'external',
      execute: () => toolContent(CONTENT, { pages: 1 }),
    }
    const entries: unknown[] = []
    const agent = auditedAgent(
      scripted([scan], [callTurn(['scan']), textTurn('Order 7 is paid.')], clock, 'm-'),
      { sink: (entry) => void entries.push(entry), clock },
    )
    const input: RunInput = INPUT
    const events = await collect(
      agent.run(input, {
        durable: desk.durableRun(),
        conversation: { store: conversations, id: 'conv-1' },
      }),
    )
    expect(events.at(-1)).toMatchObject({ type: 'run.finished', stopReason: 'end' })
    const runId = events[0]?.type === 'run.started' ? events[0].runId : ''
    const stored = {
      run: await inner.runs.load(runId),
      exchanges: await inner.conversations.load('conv-1', { last: 5 }),
    }
    const text = JSON.stringify(stored)
    for (const forbidden of FORBIDDEN) expect(text).not.toContain(forbidden)
    expect(JSON.stringify(entries)).not.toContain(PDF_DATA)

    expect(await conversations.load('conv-1', { last: 5 })).toEqual([
      { runId, input: INPUT, output: 'Order 7 is paid.' },
    ])
    const journal = (await runs.load(runId))?.journal ?? []
    expect(journal.map((entry) => entry.outcome)).toContainEqual({
      type: 'attached',
      value: { pages: 1 },
      content: CONTENT,
    })

    // A text exchange: its input sealed as the JSON text of one envelope, opened as the text.
    await conversations.append('conv-2', { runId: 'r2', input: 'Is it paid?', output: 'Yes.' })
    const [sealed] = await inner.conversations.load('conv-2', { last: 1 })
    expect(typeof sealed?.input).toBe('string')
    expect(JSON.parse(String(sealed?.input))).toMatchObject({ v: 1, kid: 'k1' })
    expect(await conversations.load('conv-2', { last: 1 })).toEqual([
      { runId: 'r2', input: 'Is it paid?', output: 'Yes.' },
    ])
  })
})
