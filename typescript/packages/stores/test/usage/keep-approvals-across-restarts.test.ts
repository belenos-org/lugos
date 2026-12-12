// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: a run waits for an approval, and the process may stop before the human answers. Keep both
// in files, so that another process shows the request, records the answer and finishes the run.
// `openStores({ app: 'desk' })` picks the folder: ~/.local/state/desk/lugos, or the same under
// $XDG_STATE_HOME. This test gives its own folder, with `jsonStorage`.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type AgentEvent, defineAgent, type Tool } from '@lugos/core'
import { createApprovals } from '@lugos/hitl'
import { jsonStorage, openStores, type Stores } from '@lugos/stores'
import { fakeModel, sequentialIds } from '@lugos/testing'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

let folder = ''
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'desk-'))
})
afterEach(() => rmSync(folder, { recursive: true, force: true }))

/** What each process builds when it starts: its stores, its desk and its agent. */
function start(sent: string[], script: Parameters<typeof fakeModel>[0]) {
  const stores: Stores = openStores(jsonStorage(folder))
  const desk = createApprovals({
    store: stores.approvals,
    clock: { now: () => Date.now() },
    runs: { store: stores.runs, ids: sequentialIds('lease-'), leaseMs: 30_000 },
  })
  const sendEmail: Tool = {
    name: 'send_email',
    description: 'Sends an email.',
    inputSchema: { type: 'object', properties: { to: { type: 'string' } } },
    effect: 'external',
    needsApproval: true,
    execute: (_input, { idempotencyKey }) => {
      sent.push(idempotencyKey)
      return 'sent'
    },
  }
  const agent = defineAgent({
    name: 'clerk',
    model: fakeModel(script),
    tools: [sendEmail],
    budget: { maxSteps: 4 },
    ids: sequentialIds('run-'),
  })
  return { desk, agent }
}
const ASKS = [
  {
    type: 'tool-call' as const,
    callId: 'call-1',
    name: 'send_email',
    input: '{"to":"a@example.invalid"}',
  },
  { type: 'finish' as const, finishReason: { unified: 'tool-calls' as const } },
]
const ENDS = [
  { type: 'text-delta' as const, delta: 'Sent.' },
  { type: 'finish' as const, finishReason: { unified: 'stop' as const } },
]
async function eventsOf(run: AsyncIterable<AgentEvent>): Promise<AgentEvent[]> {
  const events: AgentEvent[] = []
  for await (const event of run) events.push(event)
  return events
}

describe('keep approvals across restarts', () => {
  it('given a run that waits for an approval, when a second process answers it and a third one resumes it, then the email leaves once and the run ends', async () => {
    const sent: string[] = []

    const first = start(sent, [ASKS])
    const events = await eventsOf(
      first.agent.run('Write to Ana.', { durable: first.desk.durableRun() }),
    )
    await first.desk.record(events, { assignees: ['ana'], ttlMs: 86_400_000 })

    const second = start(sent, [])
    const [waiting] = await second.desk.queue({ assignee: 'ana' })
    expect(waiting).toMatchObject({ toolName: 'send_email' })
    await second.desk.answer(waiting?.requestId ?? '', { actor: 'ana', answer: 'approved' })
    expect(sent).toEqual([])

    const third = start(sent, [ENDS])
    const ready = await third.desk.resumeOptions(waiting?.runId ?? '')
    if (!ready.ready) throw new Error('the run is answered: it must be ready')
    const { resume, approvals, durable } = ready
    const last = (await eventsOf(third.agent.run(undefined, { resume, approvals, durable }))).at(-1)
    expect(last).toMatchObject({ type: 'run.finished' })
    expect(sent).toHaveLength(1)
  })
})
