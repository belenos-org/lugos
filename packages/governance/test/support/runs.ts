// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The runs the governance tests share: an agent whose scripted model calls `write` tools that
// need approval, a clock the tests move, and a durable run interrupted, approved and resumed
// through a desk over the stores (or views) a test gives.
import {
  type AgentEvent,
  type ApprovalStore,
  type Clock,
  type ConversationStore,
  defineAgent,
  type ModelStreamPart,
  type RunStore,
  type SavePort,
  type Tool,
} from '@lugos/core'
import { createApprovals } from '@lugos/hitl'
import { fakeModel, sequentialIds } from '@lugos/testing'

export const DAY = 86_400_000
export const LEASE_MS = 1_000

export type InterruptEvent = Extract<AgentEvent, { readonly type: 'interrupt' }>

/** A clock that reads `time` until the test sets another. */
export function movableClock(start: number): Clock & { set(time: number): void } {
  let time = start
  return {
    now: () => time,
    set(next) {
      time = next
    },
  }
}

/** A `write` tool that needs approval and records each input it executes with. */
export function writeTool(name: string, executed: unknown[] = []): Tool {
  return {
    name,
    description: `Runs ${name}.`,
    inputSchema: { type: 'object' },
    effect: 'write',
    needsApproval: true,
    execute: (input) => {
      executed.push(input)
      return `${name} done`
    },
  }
}

/** A model reply that calls each tool of `names` once, with `input`. */
export const callTurn = (names: readonly string[], input = '{}'): readonly ModelStreamPart[] => [
  ...names.map((name, index) => ({
    type: 'tool-call' as const,
    callId: `call-${index + 1}`,
    name,
    input,
  })),
  { type: 'finish', finishReason: { unified: 'tool-calls' } },
]

/** A model reply that ends the run with `text`. */
export const textTurn = (text: string): readonly ModelStreamPart[] => [
  { type: 'text-delta', delta: text },
  { type: 'finish', finishReason: { unified: 'stop' } },
]

export async function collect(events: AsyncIterable<AgentEvent>): Promise<AgentEvent[]> {
  const collected: AgentEvent[] = []
  for await (const event of events) collected.push(event)
  return collected
}

export const interruptsIn = (events: readonly AgentEvent[]): InterruptEvent[] =>
  events.flatMap((event) => (event.type === 'interrupt' ? [event] : []))

/** An agent named `assistant` over `tools`, following `script`, with ids `<prefix>1`, … */
export const scripted = (
  tools: readonly Tool[],
  script: readonly (readonly ModelStreamPart[])[],
  clock: Clock,
  prefix: string,
) =>
  defineAgent({
    name: 'assistant',
    model: fakeModel(script),
    tools,
    budget: { maxSteps: 4 },
    clock,
    ids: sequentialIds(prefix),
  })

/**
 * A durable run of `input` through a desk on `stores`: it calls `send`, is interrupted, recorded,
 * approved by `ana` and resumed to its end, appending one exchange to conversation
 * `conversationId`.
 */
export async function approvedRun(stores: {
  readonly runs: RunStore
  readonly approvals: ApprovalStore
  readonly conversations: ConversationStore
  readonly clock: Clock
  readonly prefix: string
  readonly conversationId: string
  readonly input?: string
}) {
  const { runs, approvals, conversations, clock, prefix, conversationId } = stores
  const desk = createApprovals({
    store: approvals,
    clock,
    runs: { store: runs, ids: sequentialIds(`${prefix}lease-`), leaseMs: LEASE_MS },
  })
  const first = scripted([writeTool('send')], [callTurn(['send'])], clock, prefix)
  const asked = interruptsIn(
    await collect(
      first.run(stores.input ?? 'Send hello.', {
        durable: desk.durableRun(),
        conversation: { store: conversations, id: conversationId },
      }),
    ),
  )
  await desk.record(asked, { assignees: ['ana'], ttlMs: DAY })
  const [interrupt] = asked
  if (interrupt === undefined) throw new Error('the run was not interrupted')
  const { requestId } = interrupt.request
  await desk.answer(requestId, { actor: 'ana', answer: 'approved' })
  const ready = await desk.resumeOptions(interrupt.state.runId)
  if (!ready.ready) throw new Error(`not ready: ${JSON.stringify(ready)}`)
  const second = scripted([writeTool('send')], [textTurn('Sent.')], clock, `${prefix}r-`)
  const result = await second.run(undefined, {
    resume: ready.resume,
    approvals: ready.approvals,
    durable: ready.durable,
    conversation: { store: conversations },
  }).result
  return { desk, runId: interrupt.state.runId, requestId, result }
}

/** `port`, in a process that dies after the save `point`: every later save never answers. */
export function killedAfter(port: SavePort, point: string) {
  let kill = () => {}
  const killed = new Promise<void>((resolve) => {
    kill = resolve
  })
  let dead = false
  const dying: SavePort = {
    journal: port.journal,
    save(save) {
      if (dead) {
        kill()
        return new Promise(() => {})
      }
      dead = save.point === point
      return port.save(save)
    },
  }
  return { port: dying, killed }
}

/**
 * A durable run of `send` through a desk on `stores` that is killed after its `reply` save point,
 * recovered once its lease expired, interrupted, approved by `ana` and resumed to its end, with
 * one exchange appended to conversation `conversationId`. Returns the final result.
 */
export async function recoveredRun(stores: {
  readonly runs: RunStore
  readonly approvals: ApprovalStore
  readonly conversations: ConversationStore
  readonly clock: Clock & { set(time: number): void }
  readonly input: string
}) {
  const { runs, approvals, conversations, clock } = stores
  const desk = createApprovals({
    store: approvals,
    clock,
    runs: { store: runs, ids: sequentialIds('lease-'), leaseMs: LEASE_MS },
  })
  const tools = [writeTool('send')]
  const { port, killed } = killedAfter(desk.durableRun(), 'reply')
  const dying = scripted(tools, [callTurn(['send'])], clock, 'run-')
  const conversation = { store: conversations, id: 'c1' }
  void collect(dying.run(stores.input, { durable: port, conversation }))
  await killed
  const stranded = await runs.load('run-1')
  clock.set(stranded?.lease?.expiresAt ?? Number.NaN)
  const recovering = await desk.resumeOptions('run-1')
  if (!recovering.ready) throw new Error(`not recovered: ${JSON.stringify(recovering)}`)
  const asked = interruptsIn(
    await collect(
      scripted(tools, [], clock, 'p2-').run(undefined, {
        resume: recovering.resume,
        approvals: recovering.approvals,
        durable: recovering.durable,
        conversation: { store: conversations },
      }),
    ),
  )
  await desk.record(asked, { assignees: ['ana'], ttlMs: DAY })
  await desk.answer(String(asked[0]?.request.requestId), { actor: 'ana', answer: 'approved' })
  const ready = await desk.resumeOptions('run-1')
  if (!ready.ready) throw new Error(`not ready: ${JSON.stringify(ready)}`)
  return scripted(tools, [textTurn('Sent.')], clock, 'p3-').run(undefined, {
    resume: ready.resume,
    approvals: ready.approvals,
    durable: ready.durable,
    conversation: { store: conversations },
  }).result
}
