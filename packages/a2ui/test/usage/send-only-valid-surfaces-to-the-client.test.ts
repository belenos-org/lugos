// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: turn the surfaces of tool results into AG-UI activities, so that only valid ones reach
// the client. The guide serves them through aguiHandler; the README maps the events of a run:
// https://github.com/belenos-org/lugos/blob/main/docs/guides/a2ui.md#a-complete-program
// https://github.com/belenos-org/lugos/blob/main/packages/a2ui/README.md#minimal-example
import { type A2uiActivity, a2uiActivity, readCatalog } from '@lugos/a2ui'
import type { AgentEvent, JsonValue, ToolResult } from '@lugos/core'
import { describe, expect, expectTypeOf, it } from 'vitest'

describe('send only valid surfaces to the client', () => {
  it("FR-UI5: given a2uiActivity(catalog), when it receives a tool.result value with a valid payload, one with an invalid payload, an error result and a text.delta, then the first returns { messageId: 'a2ui-surface-<callId>', activityType: 'a2ui-surface', content: { a2ui_operations }, replace: true } and the others return undefined", () => {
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
          properties: { component: { const: 'Text' }, text: { type: 'string' } },
          required: ['component', 'text'],
        },
      },
    })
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
})
