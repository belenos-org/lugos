// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-UI3 and FR-UI5: the validators never throw, a2uiPayload makes the model repair an invalid
// interface through output_invalid, and a2uiActivity carries only valid surfaces.

import type { AgentEvent, JsonValue, ModelStreamPart, ToolResult } from '@lugos/core'
import { defineAgent } from '@lugos/core'
import { fakeModel, fixedClock, sequentialIds } from '@lugos/testing'
import { defineTool } from '@lugos/tools'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { a2uiActivity, a2uiPayload, checkMessages, readCatalog } from '../../src/index.ts'
import {
  CATALOG_ID,
  catalogDocument,
  plantedPayloads,
  surface,
  validComponents,
} from '../support/catalog.ts'

const catalog = readCatalog(catalogDocument())

function toolTurn(input: JsonValue, callId: string): ModelStreamPart[] {
  return [
    { type: 'tool-call', callId, name: 'show', input: JSON.stringify(input) },
    { type: 'finish', finishReason: { unified: 'tool-calls' }, usage: { inputTokens: 9 } },
  ]
}

const textTurn: ModelStreamPart[] = [
  { type: 'text-delta', delta: 'Shown.' },
  { type: 'finish', finishReason: { unified: 'stop' }, usage: { inputTokens: 9 } },
]

function showTool() {
  return defineTool({
    name: 'show',
    description: 'Shows an interface to the reader.',
    input: z.object({ a2ui_operations: z.array(z.unknown()) }),
    output: a2uiPayload(catalog),
    effect: 'read',
    execute: (input) => input,
  })
}

function agentWith(script: readonly ModelStreamPart[][], maxSteps: number) {
  return defineAgent({
    name: 'reader',
    model: fakeModel(script),
    tools: [showTool()],
    budget: { maxSteps },
    clock: fixedClock(0),
    ids: sequentialIds(),
  })
}

async function collect(events: AsyncIterable<AgentEvent>): Promise<AgentEvent[]> {
  const seen: AgentEvent[] = []
  for await (const event of events) seen.push(event)
  return seen
}

function field(value: JsonValue | undefined, key: string): JsonValue | undefined {
  return isFields(value) ? value[key] : undefined
}

function isFields(value: JsonValue | undefined): value is { readonly [key: string]: JsonValue } {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

const results = (events: readonly AgentEvent[]): ToolResult[] =>
  events.flatMap((event) => (event.type === 'tool.result' ? [event.result] : []))

function hostileValues(): unknown[] {
  let deep: unknown = 'leaf'
  for (let level = 0; level < 100_000; level += 1) deep = level % 2 ? [deep] : { deep }
  const loop: Record<string, unknown> = { version: '1.0' }
  loop.self = loop
  const withModel = (dataModel: unknown): unknown[] => [
    {
      version: '1.0',
      createSurface: {
        surfaceId: 'answer',
        catalogId: CATALOG_ID,
        components: validComponents(),
        dataModel,
      },
    },
  ]
  return [
    ...[undefined, null, 0, -1.5, Number.NaN, '', 'createSurface', [], [1, 'a']],
    ...[deep, [deep], loop, [loop], withModel(loop), withModel({ deep })],
  ]
}

describe('a2uiPayload and the validators', () => {
  it('FR-UI3: given undefined, numbers, strings, arrays, deeply nested and self-referencing objects, a tool with output a2uiPayload whose scripted model sends invalid blocks then valid ones, and the same tool with an always invalid model and maxSteps 3, when they validate and the runs execute, then neither throws, the first tool result is output_invalid naming a path, the second is the payload, and the last run ends with max_steps', async () => {
    const validator = a2uiPayload(catalog)['~standard']
    for (const value of hostileValues()) {
      expect(checkMessages(catalog, value).length).toBeGreaterThan(0)
      const checked = await validator.validate(value)
      expect(checked.issues?.length ?? 0).toBeGreaterThan(0)
      const wrapped = await validator.validate({ a2ui_operations: value })
      expect(wrapped.issues?.length ?? 0).toBeGreaterThan(0)
    }

    const invalid = { a2ui_operations: plantedPayloads()[3]?.payload ?? [] }
    const valid = { a2ui_operations: surface(validComponents()) }
    const repaired = agentWith(
      [toolTurn(invalid, 'call-1'), toolTurn(valid, 'call-2'), textTurn],
      4,
    ).run('Show the opening hours.')
    const [first, second] = results(await collect(repaired))
    expect(first?.kind).toBe('error')
    expect(field(first?.output, 'code')).toBe('output_invalid')
    expect(field(first?.output, 'message')).toContain(
      '/a2ui_operations/0/createSurface/components/2/text',
    )
    expect(second).toEqual({ callId: 'call-2', name: 'show', kind: 'value', output: valid })
    expect((await repaired.result).stopReason).toBe('end')

    const stubborn = agentWith(
      [toolTurn(invalid, 'call-1'), toolTurn(invalid, 'call-2'), toolTurn(invalid, 'call-3')],
      3,
    ).run('Show the opening hours.')
    const events = await collect(stubborn)
    expect(results(events).map((result) => result.kind)).toEqual(['error', 'error', 'error'])
    expect((await stubborn.result).stopReason).toBe('max_steps')
  })
})

describe('a2uiActivity', () => {
  it("FR-UI5: given a2uiActivity(catalog), when it receives a tool.result value with a valid payload, one with an invalid payload, an error result and a text.delta, then the first returns { messageId: 'a2ui-surface-<callId>', activityType: 'a2ui-surface', content: { a2ui_operations }, replace: true } and the others return undefined", () => {
    const activities = a2uiActivity(catalog)
    const valid = surface(validComponents())
    const invalid = plantedPayloads()[0]?.payload ?? []
    const result = (kind: ToolResult['kind'], operations: JsonValue[]): AgentEvent => ({
      type: 'tool.result',
      result: { callId: 'call-7', name: 'show', kind, output: { a2ui_operations: operations } },
    })
    expect(activities(result('value', valid))).toEqual({
      messageId: 'a2ui-surface-call-7',
      activityType: 'a2ui-surface',
      content: { a2ui_operations: valid },
      replace: true,
    })
    expect(activities(result('value', invalid))).toBeUndefined()
    expect(activities(result('error', valid))).toBeUndefined()
    expect(activities({ type: 'text.delta', messageId: 'm1', delta: 'Hello' })).toBeUndefined()
  })
})
