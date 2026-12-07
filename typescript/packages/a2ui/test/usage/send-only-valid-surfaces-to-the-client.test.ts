// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: turn the surfaces of tool results into AG-UI activities, so that only valid ones reach
// the client. The guide serves them through aguiHandler; the README maps the events of a run:
// https://github.com/belenos-org/lugos/blob/main/docs/guides/a2ui.md#a-complete-program
// https://github.com/belenos-org/lugos/tree/main/typescript/packages/a2ui/README.md#minimal-example
import { type A2uiActivity, a2uiActivity, a2uiPayload, readCatalog } from '@lugos/a2ui'
import { type AgentEvent, defineAgent, type JsonValue, type ToolResult } from '@lugos/core'
import { fakeModel } from '@lugos/testing'
import { defineTool } from '@lugos/tools'
import { describe, expect, expectTypeOf, it } from 'vitest'
import { z } from 'zod'

const catalog = readCatalog({
  catalogId: 'example.com:hours',
  components: {
    Card: {
      allowedParents: ['Surface'],
      allowedChildren: ['Text'],
      properties: {
        component: { const: 'Card' },
        children: { $ref: 'common_types.json#/$defs/ChildList' },
      },
      required: ['component', 'children'],
    },
    Text: {
      allowedParents: ['Card'],
      properties: {
        component: { const: 'Text' },
        text: { type: 'string' },
        tone: { enum: ['info', 'warn'] },
      },
      required: ['component', 'text'],
    },
  },
})

describe('send only valid surfaces to the client', () => {
  it("FR-UI5: given a2uiActivity(catalog), when it receives a tool.result value with a valid payload, one with an invalid payload, an error result and a text.delta, then the first returns { messageId: 'a2ui-surface-<callId>', activityType: 'a2ui-surface', content: { a2ui_operations }, replace: true } and the others return undefined", () => {
    const operations = (components: JsonValue[]): JsonValue[] => [
      {
        version: '1.0',
        createSurface: { surfaceId: 'hours', catalogId: 'example.com:hours', components },
      },
    ]
    const valid = operations([
      { id: 'root', component: 'Card', children: ['hours'] },
      { id: 'hours', component: 'Text', text: 'Open from 8:00.' },
    ])
    // Its only error is UNALLOWED_PARENT: a Text where the design wants a Card.
    const invalid = operations([{ id: 'root', component: 'Text', text: 'Open from 8:00.' }])
    const toolResult = (kind: ToolResult['kind'], a2ui_operations: JsonValue[]): AgentEvent => ({
      type: 'tool.result',
      result: { callId: 'call-7', name: 'show_hours', kind, output: { a2ui_operations } },
    })

    // Give this function as the `activities` option of aguiHandler, or map a run's events.
    const activities = a2uiActivity(catalog)
    expectTypeOf(activities).returns.toEqualTypeOf<A2uiActivity | undefined>()

    expect(activities(toolResult('value', valid))).toEqual({
      messageId: 'a2ui-surface-call-7',
      activityType: 'a2ui-surface',
      content: { a2ui_operations: valid },
      replace: true,
    })
    expect(activities(toolResult('value', invalid))).toBeUndefined()
    const script = operations([{ id: 'root', component: 'Script', code: 'alert(1)' }])
    expect(activities(toolResult('value', script))).toBeUndefined()
    expect(activities(toolResult('error', valid))).toBeUndefined()
    expect(activities({ type: 'text.delta', messageId: 'm1', delta: 'Hello' })).toBeUndefined()
  })

  it('given a run whose model first fills a block the catalogue refuses, then a valid one, when each event of the run goes through a2uiActivity, then only the valid tool result becomes an activity', async () => {
    // The model fills a block; the tool's pure render builds the surface.
    const Block = z.object({ tone: z.string(), text: z.string() })
    const showHours = defineTool({
      name: 'show_hours',
      description: 'Shows the opening hours. tone is info or warn.',
      input: Block,
      output: a2uiPayload(catalog),
      effect: 'read',
      execute: ({ tone, text }: z.infer<typeof Block>) => ({
        a2ui_operations: [
          {
            version: '1.0',
            createSurface: {
              surfaceId: 'hours',
              catalogId: 'example.com:hours',
              components: [
                { id: 'root', component: 'Card', children: ['hours'] },
                { id: 'hours', component: 'Text', tone, text },
              ],
            },
          },
        ],
      }),
    })
    const showStep = (callId: string, tone: string) => [
      {
        type: 'tool-call' as const,
        callId,
        name: 'show_hours',
        input: JSON.stringify({ tone, text: 'Open from 8:00.' }),
      },
      { type: 'finish' as const, finishReason: { unified: 'tool-calls' as const } },
    ]
    const agent = defineAgent({
      name: 'reader',
      model: fakeModel([
        showStep('call-1', 'loud'),
        showStep('call-2', 'info'),
        [
          { type: 'text-delta', delta: 'Shown.' },
          { type: 'finish', finishReason: { unified: 'stop' } },
        ],
      ]),
      tools: [showHours],
      budget: { maxSteps: 4 },
    })

    const activities = a2uiActivity(catalog)
    const sent: A2uiActivity[] = []
    for await (const event of agent.run('When does the harbour open?')) {
      const activity = activities(event)
      if (activity !== undefined) sent.push(activity)
    }
    expect(sent.map((activity) => activity.messageId)).toEqual(['a2ui-surface-call-2'])
  })
})
