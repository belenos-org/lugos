// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: make an invalid interface go back to the model as output_invalid, so it can repair it.
// The model fills the application's blocks and a pure render builds the surface; the model never
// writes the component tree. The guide's complete program shows the happy path:
// https://github.com/belenos-org/lugos/blob/main/docs/guides/a2ui.md#a-complete-program
import { type A2uiPayload, a2uiPayload, checkMessages, readCatalog } from '@lugos/a2ui'
import { type AgentEvent, defineAgent, type JsonValue } from '@lugos/core'
import { fakeModel, fixedClock, sequentialIds } from '@lugos/testing'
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
        text: { $ref: 'common_types.json#/$defs/DynamicString' },
        tone: { enum: ['info', 'warn'] },
      },
      required: ['component', 'text'],
    },
  },
})

/** The tool output of one surface: a Card holding the given components. */
const payload = (...children: JsonValue[]): A2uiPayload => ({
  a2ui_operations: [
    {
      version: '1.0',
      createSurface: {
        surfaceId: 'hours',
        catalogId: 'example.com:hours',
        components: [{ id: 'root', component: 'Card', children: ['hours'] }, ...children],
      },
    },
  ],
})

describe('let the model repair an invalid interface', () => {
  it('given a surface with two errors, and one whose only error is a Text at the top, when the a2uiPayload validator checks them, then it returns one issue per error, each starting with the JSON Pointer of its place, and refuses both', async () => {
    const validator = a2uiPayload(catalog)['~standard']

    const valid = payload({ id: 'hours', component: 'Text', text: 'Open from 8:00.' })
    expect(await validator.validate(valid)).toEqual({ value: valid })
    // An issue about the whole value names its place too: the root pointer '/'.
    expect((await validator.validate(undefined)).issues?.[0]?.message).toMatch(/^\/: /)

    const twoErrors = payload({ id: 'hours', component: 'Text', text: 8, color: 'red' })
    const checked = await validator.validate(twoErrors)
    expect(checked.issues?.map((issue) => issue.message.split(':')[0])).toEqual([
      '/a2ui_operations/0/createSurface/components/1/text',
      '/a2ui_operations/0/createSurface/components/1/color',
    ])

    const textAtTheTop: A2uiPayload = {
      a2ui_operations: [
        {
          version: '1.0',
          createSurface: {
            surfaceId: 'hours',
            catalogId: 'example.com:hours',
            components: [{ id: 'root', component: 'Text', text: 'Open from 8:00.' }],
          },
        },
      ],
    }
    expect(checkMessages(catalog, textAtTheTop.a2ui_operations)).toEqual([
      expect.objectContaining({ code: 'UNALLOWED_PARENT' }),
    ])
    expect((await validator.validate(textAtTheTop)).issues).toHaveLength(1)

    expectTypeOf<A2uiPayload>().toEqualTypeOf<{ readonly a2ui_operations: readonly JsonValue[] }>()
    const accepted = await validator.validate(valid)
    if (accepted.issues === undefined) expectTypeOf(accepted.value).toEqualTypeOf<A2uiPayload>()
    // @ts-expect-error: a2ui_operations is the list of messages, not one message.
    const oneMessage: A2uiPayload = { a2ui_operations: { version: '1.0' } }
    expect((await validator.validate(oneMessage)).issues).toHaveLength(1)
  })

  it('FR-UI3: given undefined, numbers, strings, arrays, deeply nested and self-referencing objects, a tool with output a2uiPayload whose scripted model sends invalid blocks then valid ones, and the same tool with an always invalid model and maxSteps 3, when they validate and the runs execute, then neither throws, the first tool result is output_invalid naming a path, the second is the payload, and the last run ends with max_steps', async () => {
    // checkMessages and the validator return errors, never throw, whatever the value.
    let deep: unknown = 'leaf'
    for (let level = 0; level < 100_000; level += 1) deep = level % 2 ? [deep] : { deep }
    const loop: { [key: string]: unknown } = { version: '1.0' }
    loop.self = loop
    const hostile: unknown[] = [undefined, null, 0, Number.NaN, '', 'createSurface', [], [1, 'a']]
    const unreadable = {}
    Object.defineProperty(unreadable, 'version', {
      enumerable: true,
      get: () => {
        throw new Error('no')
      },
    })
    hostile.push(deep, [deep], loop, [loop], [unreadable])
    expect(checkMessages(catalog, [unreadable])).toEqual([
      { code: 'VALIDATION_FAILED', path: '', message: 'the value cannot be read' },
    ])
    for (const dataModel of [loop, { deep }]) {
      const components = [{ id: 'root', component: 'Card', children: [] }]
      const createSurface = { surfaceId: 'hours', catalogId: 'example.com:hours', components }
      hostile.push([{ version: '1.0', createSurface: { ...createSurface, dataModel } }])
    }
    const validator = a2uiPayload(catalog)['~standard']
    for (const value of hostile) {
      expect(checkMessages(catalog, value).length).toBeGreaterThan(0)
      expect((await validator.validate(value)).issues?.length).toBeGreaterThan(0)
      const wrapped = await validator.validate({ a2ui_operations: value })
      expect(wrapped.issues?.length).toBeGreaterThan(0)
    }

    // The model fills a block; the tool's pure render turns it into the surface.
    const Block = z.object({ tone: z.string(), text: z.string() })
    const render = ({ tone, text }: z.infer<typeof Block>): A2uiPayload =>
      payload({ id: 'hours', component: 'Text', tone, text })
    const show = defineTool({
      name: 'show_hours',
      description: 'Shows the opening hours. tone is info or warn.',
      input: Block,
      output: a2uiPayload(catalog),
      effect: 'read',
      execute: render,
    })
    // 'loud' is no tone of the catalogue: the surface is invalid and goes back to the model.
    const invalid = { tone: 'loud', text: 'Open from 8:00.' }
    const valid = { tone: 'info', text: 'Open from 8:00.' }
    const showStep = (block: z.infer<typeof Block>, callId: string) => [
      { type: 'tool-call' as const, callId, name: 'show_hours', input: JSON.stringify(block) },
      { type: 'finish' as const, finishReason: { unified: 'tool-calls' as const } },
    ]
    const results = async (events: AsyncIterable<AgentEvent>) => {
      const seen = []
      for await (const event of events) if (event.type === 'tool.result') seen.push(event.result)
      return seen
    }

    const repaired = defineAgent({
      name: 'reader',
      model: fakeModel([
        showStep(invalid, 'call-1'),
        showStep(valid, 'call-2'),
        [
          { type: 'text-delta', delta: 'Shown.' },
          { type: 'finish', finishReason: { unified: 'stop' } },
        ],
      ]),
      tools: [show],
      budget: { maxSteps: 4 },
      clock: fixedClock(0),
      ids: sequentialIds(),
    }).run('Show the opening hours.')
    const [first, second] = await results(repaired)
    expect(first).toMatchObject({
      callId: 'call-1',
      kind: 'error',
      output: {
        code: 'output_invalid',
        message: expect.stringContaining('/a2ui_operations/0/createSurface/components/1/tone'),
      },
    })
    expect(second).toEqual({
      callId: 'call-2',
      name: 'show_hours',
      kind: 'value',
      output: render(valid),
    })
    expect((await repaired.result).stopReason).toBe('end')

    const stubborn = defineAgent({
      name: 'reader',
      model: fakeModel([
        showStep(invalid, 'call-1'),
        showStep(invalid, 'call-2'),
        showStep(invalid, 'call-3'),
      ]),
      tools: [show],
      budget: { maxSteps: 3 },
      clock: fixedClock(0),
      ids: sequentialIds(),
    }).run('Show the opening hours.')
    expect((await results(stubborn)).map((result) => result.kind)).toEqual([
      'error',
      'error',
      'error',
    ])
    expect((await stubborn.result).stopReason).toBe('max_steps')
  })
})
