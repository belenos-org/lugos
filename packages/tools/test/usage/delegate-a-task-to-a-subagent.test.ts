// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: let an agent delegate a task to a subagent with its own instructions, tools and budget.
// The subagent runs inside one tool call: its output is the tool's value, its usage is charged to
// the parent's budget, and its approvals surface as one question of the parent's run. Pass `ids`
// to the child: its run id and its tools' idempotency keys then derive from the parent call's.
import {
  type AgentEvent,
  defineAgent,
  type IdGen,
  type SerializedRunState,
  type Tool,
} from '@lugos/core'
import { fakeModel } from '@lugos/testing'
import { type AgentToolOptions, agentTool } from '@lugos/tools'
import { describe, expect, it } from 'vitest'

const refunded: string[] = []
const refund: Tool = {
  name: 'refund',
  description: 'Refunds an order.',
  inputSchema: { type: 'object' },
  effect: 'write',
  needsApproval: true,
  execute: () => {
    refunded.push('order 7')
    return 'refunded'
  },
}

describe('delegate a task to a subagent', () => {
  it("given an agentTool over a billing subagent whose refund needs approval, when the parent runs, is interrupted, then resumed with the refund approved, then the parent's ask holds one boolean field per child request, the refund runs, the child's output is the tool's value, and the child's usage is in the parent's", async () => {
    // The child's model is shared by its segments: it continues where it stopped.
    const childModel = fakeModel([
      [
        { type: 'tool-call', callId: 'c1', name: 'refund', input: '{}' },
        {
          type: 'finish',
          finishReason: { unified: 'tool-calls' },
          usage: { inputTokens: 30, outputTokens: 8 },
        },
      ],
      [
        { type: 'text-delta', delta: 'Order 7 refunded.' },
        {
          type: 'finish',
          finishReason: { unified: 'stop' },
          usage: { inputTokens: 50, outputTokens: 4 },
        },
      ],
    ])
    const childEvents: AgentEvent['type'][] = []
    const options: AgentToolOptions = {
      name: 'billing',
      description: 'Handles a billing task: refunds and invoices.',
      // Required: the caller knows what the child's tools do.
      effect: 'write',
      child: (ids: IdGen) =>
        defineAgent({
          name: 'billing',
          instructions: 'Refund only what the task names.',
          model: childModel,
          tools: [refund],
          budget: { maxSteps: 4, maxOutputTokens: 500 },
          ids,
        }),
      // The child's events never enter the parent's stream.
      onEvent: (event) => childEvents.push(event.type),
    }
    const support = defineAgent({
      name: 'support',
      model: fakeModel([
        [
          { type: 'tool-call', callId: 'p1', name: 'billing', input: '{"task":"Refund order 7."}' },
          {
            type: 'finish',
            finishReason: { unified: 'tool-calls' },
            usage: { inputTokens: 20, outputTokens: 5 },
          },
        ],
        [
          { type: 'text-delta', delta: 'Your refund is done.' },
          {
            type: 'finish',
            finishReason: { unified: 'stop' },
            usage: { inputTokens: 70, outputTokens: 6 },
          },
        ],
      ]),
      tools: [agentTool(options)],
      budget: { maxSteps: 4 },
    })

    const first = await support.run('Please refund order 7.').result
    expect(first.stopReason).toBe('interrupted')
    const [ask] = first.state?.approvals ?? []
    // One boolean field per child request, described by its reason, tool and effect.
    const fields = Object.values(ask?.elicitation?.requestedSchema.properties ?? {})
    expect(fields).toEqual([
      {
        type: 'boolean',
        title: 'Approve',
        description: 'refund needs approval (tool refund, effect write)',
      },
    ])
    expect(refunded).toEqual([])

    // The application stores the state (the carry is server state) and resumes with the answer.
    const saved: SerializedRunState = JSON.parse(JSON.stringify(first.state))
    const field = Object.keys(ask?.elicitation?.requestedSchema.properties ?? {})[0] ?? ''
    const resumed = support.run(undefined, {
      resume: saved,
      approvals: {
        [ask?.requestId ?? '']: { answer: 'approved', content: { [field]: true } },
      },
    })
    const results: unknown[] = []
    for await (const event of resumed) {
      if (event.type === 'tool.result') results.push(event.result.output)
    }
    const done = await resumed.result

    expect(refunded).toEqual(['order 7'])
    expect(results).toEqual(['Order 7 refunded.'])
    expect(done.output).toBe('Your refund is done.')
    // The parent's usage counts the child's two model calls with its own.
    expect(done.usage).toEqual({ inputTokens: 50 + 70, outputTokens: 4 + 6 })
    expect(first.usage).toEqual({ inputTokens: 20 + 30, outputTokens: 5 + 8 })
    expect(childEvents).toContain('interrupt')
  })
})
