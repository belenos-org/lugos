// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-CTX22 (plan.md, M13; ADR 0016, section 11), the client side: a subagent's approvals surface
// as the parent's one interrupt, whose carry holds the child's state. The carry is server state:
// the AG-UI events a client receives describe the question and never hold the child's state.
import { aguiEvents } from '@lugos/ag-ui'
import { type AgentEvent, defineAgent, type IdGen, type Tool } from '@lugos/core'
import { fakeModel } from '@lugos/testing'
import { agentTool } from '@lugos/tools'
import { describe, expect, it } from 'vitest'

const refund: Tool = {
  name: 'refund',
  description: 'Refunds an order.',
  inputSchema: { type: 'object' },
  effect: 'write',
  needsApproval: true,
  execute: () => 'refunded',
}

describe('a subagent approval seen by an AG-UI client', () => {
  it("FR-CTX22: given a child with a tool needing approval behind agentTool, when the parent runs and ends interrupted, then the parent's ask carries the child state, and the AG-UI events mapped from the parent's events hold the question but not the carry", async () => {
    const childModel = fakeModel([
      [
        { type: 'tool-call', callId: 'c1', name: 'refund', input: '{}' },
        { type: 'finish', finishReason: { unified: 'tool-calls' } },
      ],
    ])
    const childRuns: string[] = []
    const billing = agentTool({
      name: 'billing',
      description: 'Handles a billing task.',
      effect: 'write',
      child: (ids: IdGen) =>
        defineAgent({
          name: 'billing',
          model: childModel,
          tools: [refund],
          budget: { maxSteps: 3 },
          ids,
        }),
      onEvent: (event) => {
        if (event.type === 'run.started') childRuns.push(event.runId)
      },
    })
    const support = defineAgent({
      name: 'support',
      model: fakeModel([
        [
          { type: 'tool-call', callId: 'p1', name: 'billing', input: '{"task":"Refund order 7."}' },
          { type: 'finish', finishReason: { unified: 'tool-calls' } },
        ],
      ]),
      tools: [billing],
      budget: { maxSteps: 3 },
    })

    const events: AgentEvent[] = []
    for await (const event of support.run('Please refund order 7.')) events.push(event)

    const asked = events.find((event) => event.type === 'interrupt')
    expect(JSON.stringify(asked)).toContain(childRuns[0])
    const client = JSON.stringify(aguiEvents(events, { threadId: 'thread-1', runId: 'run-1' }))
    expect(client).toContain('refund needs approval')
    expect(client).not.toContain(String(childRuns[0]))
    expect(client).not.toContain('carry')
  })
})
