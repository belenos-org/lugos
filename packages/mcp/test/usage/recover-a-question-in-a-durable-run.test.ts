// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: keep a server's question across processes with `@lugos/hitl`'s desk and a run store,
// and recover when a process dies while the answered tool call is in flight.
// The README's "Server questions (input-required rounds)" section, items "requestState is
// sensitive" and "After a crash". A process is killed here by a save that never answers: it
// never settles, like a dead process. The server is built in process with the official SDK.
import {
  type AgentEvent,
  type Clock,
  defineAgent,
  type ModelStreamPart,
  type SavePort,
  type Tool,
} from '@lugos/core'
import { createApprovals, memoryApprovalStore, memoryRunStore } from '@lugos/hitl'
import { connectMcp, type Fetch } from '@lugos/mcp'
import { fakeModel, sequentialIds } from '@lugos/testing'
import { createMcpHandler, McpServer } from '@modelcontextprotocol/server'
import { describe, expect, it } from 'vitest'

/** The server's opaque state: a short-lived credential, in a real server. */
const requestState = 'request-state-canary-5f1c'

describe('recover a server’s question in a durable run', () => {
  it('FR-MCP10: given @lugos/hitl’s desk with memoryApprovalStore and runs: { store: memoryRunStore(), ... }; a durable run whose untrusted (external) MCP tool asks once; the interrupt recorded and answered approved; the resumed process killed after the retry’s begin; a second process acting on desk.resumeOptions at expiresAt, when the second process runs, then it ends interrupted with an unknown-outcome request for the tool’s key; the server’s tool handler ran exactly twice; the run record’s state holds the request’s carry and the approval record does not', async () => {
    let ran = 0
    const handler = createMcpHandler(() => {
      const server = new McpServer({ name: 'deployer', version: '1.0.0' })
      server.registerTool('deploy', { description: 'Deploys.' }, (ctx) => {
        ran += 1
        return ctx.mcpReq.inputResponses === undefined
          ? {
              resultType: 'input_required',
              inputRequests: {
                confirm: {
                  method: 'elicitation/create',
                  params: {
                    message: 'Deploy to production?',
                    requestedSchema: {
                      type: 'object',
                      properties: { ok: { type: 'boolean' } },
                      required: ['ok'],
                    },
                  },
                },
              },
              requestState,
            }
          : { content: [{ type: 'text', text: 'deployed' }] }
      })
      return server
    })
    const fetch: Fetch = (input, init) => handler.fetch(new Request(input, init))
    const connect = () => connectMcp({ url: 'http://deployer.test/mcp', fetch })

    // A clock the test moves forward, as time passes between processes.
    let now = 1_000
    const clock: Clock = { now: () => now }
    const approvals = memoryApprovalStore()
    const runs = memoryRunStore()
    const desk = createApprovals({
      store: approvals,
      clock,
      runs: { store: runs, ids: sequentialIds('lease-'), leaseMs: 1_000 },
    })
    // Each process defines the agent over the tools its own connection listed.
    const deployer = (tools: readonly Tool[], process: string, script: ModelStreamPart[][]) =>
      defineAgent({
        name: 'deployer',
        model: fakeModel(script),
        tools,
        budget: { maxSteps: 4 },
        clock,
        ids: sequentialIds(`${process}-`),
      })
    const done: ModelStreamPart[] = [
      { type: 'text-delta', delta: 'Deployed.' },
      { type: 'finish', finishReason: { unified: 'stop' } },
    ]

    // The first process: the untrusted tool is external; it asks, and the run interrupts.
    const first = await connect()
    expect(first.tools.map(({ name, effect }) => [name, effect])).toEqual([['deploy', 'external']])
    const asking = deployer(first.tools, 'p1', [
      [
        { type: 'tool-call', callId: 'c1', name: 'deploy', input: '{}' },
        { type: 'finish', finishReason: { unified: 'tool-calls' } },
      ],
      done,
    ])
    const events: AgentEvent[] = []
    for await (const event of asking.run('Deploy.', { durable: desk.durableRun() })) {
      events.push(event)
    }
    await first.close()
    const asked = events.flatMap((event) => (event.type === 'interrupt' ? [event] : []))
    const [question] = asked
    const runId = question?.state.runId ?? expect.fail('the run did not interrupt')
    const carry = JSON.stringify(question?.request.carry)
    expect(carry).toContain(requestState)

    // A person answers on the desk.
    await desk.record(asked, { assignees: [], ttlMs: 86_400_000, asker: 'alice' })
    const requestId = question?.request.requestId ?? ''
    const answered = await desk.answer(requestId, {
      actor: 'alice',
      answer: 'approved',
      content: { ok: true },
    })
    expect(answered.kind).toBe('ok')

    // The resumed process sends the retry, then dies before its settle save.
    const resumed = await desk.resumeOptions(runId)
    if (!resumed.ready) expect.fail(`not ready: ${JSON.stringify(resumed)}`)
    const saved: string[] = []
    let kill = () => {}
    const killed = new Promise<void>((resolve) => {
      kill = resolve
    })
    const dying: SavePort = {
      journal: resumed.durable.journal,
      save(save) {
        saved.push(save.point)
        if (save.point !== 'settle') return resumed.durable.save(save)
        kill()
        return new Promise(() => {})
      },
    }
    const second = await connect()
    const retrying = deployer(second.tools, 'p2', [done])
    const { resume, approvals: answers } = resumed
    void retrying.run(undefined, { resume, approvals: answers, durable: dying }).result
    await killed
    await second.close()
    expect(saved).toEqual(['begin', 'settle'])

    // The carry is kept at rest in the run record's state, the only place that holds it.
    const stranded = await runs.load(runId)
    expect(JSON.stringify(stranded?.state)).toContain(carry)

    // Another process acts on resumeOptions once the dead process's lease has expired.
    now = stranded?.lease?.expiresAt ?? expect.fail('no lease')
    const recovered = await desk.resumeOptions(runId)
    if (!recovered.ready) expect.fail(`not ready: ${JSON.stringify(recovered)}`)
    const third = await connect()
    const result = await deployer(third.tools, 'p3', [done]).run(undefined, {
      resume: recovered.resume,
      approvals: recovered.approvals,
      durable: recovered.durable,
    }).result
    await third.close()

    // The outcome of the retry is unknown: the run asks a person, by the tool call's key.
    expect(result.stopReason).toBe('interrupted')
    const key = `${runId}:1:0`
    expect(result.state?.approvals.map(({ outcomeUnknown }) => outcomeUnknown)).toEqual([{ key }])
    expect(ran).toBe(2)
    expect((await runs.load(runId))?.journal.map((entry) => entry.key)).toEqual([key])
    const stored = await desk.get(requestId)
    expect(stored?.status).toBe('approved')
    expect(JSON.stringify(stored)).not.toContain(requestState)
    expect(JSON.stringify(approvals)).not.toContain(requestState)
  })
})
