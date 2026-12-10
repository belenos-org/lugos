// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The stored media run that `wire.json` and `sealed.json` read (ADR 0026 §2 and §5): a durable
// run with a conversation, whose input holds an image by URL and an inline PDF and whose
// `external` tool returns tool content, so its journal holds an `attached` outcome. It runs on
// the reference's memory stores, clear, as `governance/test/acceptance/media-encrypted.test.ts`
// runs it on sealed ones.
import type { AgentEvent, ContentPart, ConversationExchange, RunRecord } from '@lugos/core'
import { createApprovals, memoryApprovalStore, memoryRunStore } from '@lugos/hitl'
import { fixedClock, memoryConversationStore, sequentialIds } from '@lugos/testing'
import { agentOf, type MediaRun, PNG, text, textReply, toolReply } from './support.ts'

/** What must never be in clear in a sealed store: the payloads, the URL and the tool's text. */
export const SIGNED = 'https://images.example.test/scan.webp?sig=SIGNED-SECRET'
const PDF_DATA = 'JVBERi0xLjQK'
export const FORBIDDEN = [PNG.data, PDF_DATA, SIGNED, 'SIGNED-SECRET', 'Page 1 of the order']

const CONTENT: readonly ContentPart[] = [text('Page 1 of the order.'), PNG]

export const STORE_RUN: MediaRun = {
  agent: {
    name: 'clerk',
    budget: { maxSteps: 2 },
    tools: [
      {
        name: 'scan',
        description: 'Scans an order.',
        inputSchema: { type: 'object' },
        // An external tool call is journaled, its outcome with it.
        effect: 'external',
        calls: { 'call-1': { content: CONTENT, output: { pages: 1 } } },
      },
    ],
    clock: { start: 1_000, step: 1 },
  },
  model: {
    id: 'scripted:store',
    turns: [toolReply('call-1', 'scan', {}), textReply('Order 7 is paid.')],
  },
  ids: { prefix: 'run-' },
  input: [
    text('Read this scan.'),
    { type: 'image', mediaType: 'image/webp', url: SIGNED },
    { type: 'file', mediaType: 'application/pdf', filename: 'order.pdf', data: PDF_DATA },
  ],
}
export const CONVERSATION = 'conv-1'

/** The stored run: its events, its run record and its conversation's exchanges, clear. */
export async function storedRun(): Promise<{
  readonly events: readonly AgentEvent[]
  readonly record: RunRecord
  readonly exchanges: readonly ConversationExchange[]
}> {
  const clock = fixedClock(1_000, 1)
  const runs = memoryRunStore({ clock })
  const conversations = memoryConversationStore({ clock })
  const desk = createApprovals({
    store: memoryApprovalStore({ clock }),
    clock,
    runs: { store: runs, ids: sequentialIds('lease-'), leaseMs: 60_000 },
  })
  const events: AgentEvent[] = []
  const run = agentOf(STORE_RUN).run(STORE_RUN.input, {
    durable: desk.durableRun(),
    conversation: { store: conversations, id: CONVERSATION },
  })
  for await (const event of run) events.push(event)
  const started = events[0]
  if (started?.type !== 'run.started') throw new Error('store: the run did not start')
  const record = await runs.load(started.runId)
  if (record === undefined || record.status !== 'ended') throw new Error('store: no ended record')
  if (!record.journal.some((entry) => entry.outcome?.type === 'attached')) {
    throw new Error('store: no attached outcome in the journal')
  }
  const exchanges = await conversations.load(CONVERSATION, { last: 10 })
  return { events, record: JSON.parse(JSON.stringify(record)), exchanges }
}
