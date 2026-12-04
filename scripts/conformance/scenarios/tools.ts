// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The scenarios of `@lugos/tools` (ADR 0018, section 4): `defineTool` validation, `retrying`,
// `todoTool` and `agentTool`, each in an agent run. Input validators are hand-written, so that
// every message in the fixture is one an implementation writes the same way.
import { defineAgent, type IdGen, type ModelStreamPart, toolError } from '@lugos/core'
import { agentTool, defineTool, retrying, todoTool } from '@lugos/tools'
import type { CodeScenario } from '../events.ts'
import { schema } from './support.ts'

const setup = { ids: { prefix: 'id-' }, clock: { start: 0, step: 1 } } as const
type Turns = readonly (readonly ModelStreamPart[])[]

const calls = (
  ...each: readonly [callId: string, name: string, input: unknown][]
): ModelStreamPart[] => [
  ...each.map(([callId, name, input]): ModelStreamPart => {
    return { type: 'tool-call', callId, name, input: JSON.stringify(input) }
  }),
  { type: 'finish', finishReason: { unified: 'tool-calls' } },
]
const text = (delta: string): ModelStreamPart[] => [
  { type: 'text-delta', delta },
  { type: 'finish', finishReason: { unified: 'stop' } },
]

/** The input of `plan_trip`: a city, and a number of days that defaults to 1. */
const tripInput = {
  schema: {
    type: 'object',
    properties: { city: { type: 'string' }, days: { type: 'integer', default: 1 } },
    required: ['city'],
  },
  validate: schema(
    (value) =>
      typeof value === 'object' &&
      value !== null &&
      'city' in value &&
      typeof value.city === 'string'
        ? {
            city: value.city,
            days: 'days' in value && typeof value.days === 'number' ? value.days : 1,
          }
        : undefined,
    'city must be a string',
  ),
}

export const TOOLS: readonly CodeScenario[] = [
  {
    driver: 'code',
    source: 'packages/tools/test/usage/define-a-tool-from-a-schema.test.ts',
    case: 'wrong-shape',
    title:
      'FR-TL1: given a tool defined from a schema, when the model sends input of the wrong shape, then the tool call returns an input_invalid error result to the model and execute never runs',
    exact: true,
    setup,
    async run(harness) {
      const planTrip = defineTool({
        name: 'plan_trip',
        description: 'Plan a trip to a city.',
        input: tripInput,
        effect: 'read',
        execute: ({ city, days }) => `${days} day(s) in ${city}`,
      })
      const agent = defineAgent({
        name: 'planner',
        model: harness.scripted('fake:model', [
          calls(['call-1', 'plan_trip', { city: 3 }]),
          text('Here is your plan.'),
        ]),
        tools: [harness.gate(planTrip)],
        budget: { maxSteps: 3 },
        ...harness.settings(0, 1, 'id-'),
      })
      await harness.record(agent.run('Plan a trip to Lyon.'))
    },
  },
  {
    driver: 'code',
    source: 'packages/tools/test/acceptance/retrying.test.ts',
    case: 'failed-threw-then-value',
    title:
      'FR-RES21: given an idempotent tool that returns tool_failed, throws, then returns a value, maxRetries 3 and a recording delayMs and sleep, when one tool call runs, then the result is the value, execute ran 3 times with equal idempotencyKey and callId, delayMs received 1 then 2, and sleep received their values and ctx.signal',
    exact: true,
    setup,
    async run(harness) {
      let attempts = 0
      const reserve = defineTool({
        name: 'reserve',
        description: 'Reserve a book.',
        input: {
          schema: {
            type: 'object',
            properties: { bookId: { type: 'string' } },
            required: ['bookId'],
          },
          validate: schema(
            (value) =>
              typeof value === 'object' &&
              value !== null &&
              'bookId' in value &&
              typeof value.bookId === 'string'
                ? { bookId: value.bookId }
                : undefined,
            'bookId must be a string',
          ),
        },
        effect: 'external',
        idempotent: true,
        execute: () => {
          attempts++
          if (attempts === 1) return toolError('tool_failed', 'the catalogue is busy')
          if (attempts === 2) throw new Error('connection reset')
          return { reserved: true, attempts }
        },
      })
      const wrapped = retrying(reserve, {
        maxRetries: 3,
        delayMs: (attempt) => attempt * 100,
        sleep: async () => {},
      })
      const agent = defineAgent({
        name: 'library',
        model: harness.scripted('fake:model', [
          calls(['call-1', 'reserve', { bookId: 'b-7' }]),
          text('Reserved.'),
        ]),
        tools: [harness.gate(wrapped)],
        budget: { maxSteps: 3 },
        ...harness.settings(0, 1, 'id-'),
      })
      await harness.record(agent.run('Reserve b-7.'))
    },
  },
  {
    driver: 'code',
    source: 'packages/tools/test/acceptance/todo-tool.test.ts',
    case: 'lists-and-parallel-calls',
    title:
      "FR-CTX19: given todoTool() in an agent with its middleware, when the model calls it with a list of three items, then two, then twice in one reply, then with a status done, then the first two results are exactly the lists sent, both parallel calls are denied and neither runs, the invalid status gives input_invalid, the tool's effect is read and it is idempotent, and no system message changes during the run",
    exact: true,
    parallel: 2,
    setup,
    async run(harness) {
      const three = [
        { content: 'Read the brief', status: 'completed' },
        { content: 'Draft the plan', status: 'in_progress' },
        { content: 'Send it', status: 'pending' },
      ]
      const two = [
        { content: 'Draft the plan', status: 'completed' },
        { content: 'Send it', status: 'in_progress' },
      ]
      const { tool, middleware } = todoTool()
      const turns: Turns = [
        calls(['c1', 'write_todos', { todos: three }]),
        calls(['c2', 'write_todos', { todos: two }]),
        calls(['c3', 'write_todos', { todos: [] }], ['c4', 'write_todos', { todos: two }]),
        calls(['c5', 'write_todos', { todos: [{ content: 'Send it', status: 'done' }] }]),
        text('Sent.'),
      ]
      const agent = defineAgent({
        name: 'planner',
        instructions: 'Plan, then act.',
        model: harness.scripted('fake:model', turns),
        tools: [harness.gate(tool)],
        middleware: [middleware],
        budget: { maxSteps: 6 },
        ...harness.settings(0, 1, 'id-'),
      })
      await harness.record(agent.run('Send the plan.'))
    },
  },
  {
    driver: 'code',
    source: 'packages/tools/test/acceptance/agent-tool.test.ts',
    case: 'child-ends-done',
    title:
      'FR-CTX20: given agentTool with onEvent, over a child that ends with output "done", children that stop with max_steps, budget and a run.error coded x, and a parent aborted while its child waits, when each parent runs, then the tool result is "done", each stop gives a tool_failed result naming the reason or the code, and on the abort onEvent receives the child run.finished with aborted and the parent ends aborted',
    exact: true,
    setup,
    async run(harness) {
      const childModel = harness.scripted('fake:model', [text('done')])
      const delegate = agentTool({
        name: 'delegate',
        description: 'Delegates.',
        effect: 'read',
        child: (ids: IdGen) =>
          defineAgent({ name: 'child', model: childModel, budget: { maxSteps: 4 }, ids }),
      })
      const agent = defineAgent({
        name: 'parent',
        model: harness.scripted('fake:model', [
          calls(['p1', 'delegate', { task: 'Do it.' }]),
          text('Parent done.'),
        ]),
        tools: [harness.gate(delegate)],
        budget: { maxSteps: 4 },
        ...harness.settings(0, 1, 'id-'),
      })
      await harness.record(agent.run('Go.'))
    },
  },
]
