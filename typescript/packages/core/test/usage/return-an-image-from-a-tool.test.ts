// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: let a tool give the model an image besides its JSON answer. The tool returns
// `toolContent(parts, output)`: the result is of kind `content`, with `output` (the JSON value)
// and `content` (the parts). Tool content is inline only: a part with a `url`, a faulty part, or
// tool content from the end tool gives a `tool_failed` result, and the run goes on.
//
// The model is a `ModelPort` written here: model call n streams turn n of a script. A provider
// adapter that cannot carry tool content refuses the model call before sending it. A durable run
// journals a write tool's tool content as the outcome `attached`, with its output and its parts.

import {
  type AgentEvent,
  defineAgent,
  type ImagePart,
  isToolContent,
  type ModelPort,
  type ModelRequest,
  type ModelStreamPart,
  type Save,
  type SavePort,
  type Tool,
  type ToolContent,
  type ToolResult,
  toolContent,
} from '@lugos/core'
import { describe, expect, expectTypeOf, it } from 'vitest'

function scriptedModel(turns: readonly (readonly ModelStreamPart[])[]) {
  const requests: ModelRequest[] = []
  const model: ModelPort = {
    id: 'test:scripted',
    async *stream(request) {
      requests.push(request)
      const turn = turns[requests.length - 1]
      if (turn === undefined) throw new Error(`no scripted turn for model call ${requests.length}`)
      yield* turn
    },
  }
  return { model, requests }
}

/** A reply asking for each named tool, with no input. */
const calls = (...names: string[]): ModelStreamPart[] => [
  ...names.map((name, index) => ({
    type: 'tool-call' as const,
    callId: `c${index + 1}`,
    name,
    input: '{}',
  })),
  { type: 'finish', finishReason: { unified: 'tool-calls' } },
]
const answer = (text: string): ModelStreamPart[] => [
  { type: 'text-delta', delta: text },
  { type: 'finish', finishReason: { unified: 'stop' } },
]

/** A real 1×1 PNG, base64-encoded. */
const pixel: ImagePart = {
  type: 'image',
  mediaType: 'image/png',
  data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
}

const results = (events: readonly AgentEvent[]): ToolResult[] =>
  events.flatMap((event) => (event.type === 'tool.result' ? [event.result] : []))

describe('return an image from a tool', () => {
  it('given a chart tool returning toolContent with a PNG and a JSON value, and one returning an image by URL, when the agent runs, then the model reads a content result with both, and the URL gives tool_failed', async () => {
    const plot: Tool = {
      name: 'plot_sales',
      description: 'Plot the monthly sales.',
      inputSchema: { type: 'object' },
      effect: 'read',
      execute: () => toolContent([{ type: 'text', text: 'Monthly sales:' }, pixel], { months: 12 }),
    }
    const fetchChart: Tool = {
      name: 'fetch_chart',
      description: 'Find a chart online.',
      inputSchema: { type: 'object' },
      effect: 'read',
      // A URL in tool content would let the tool choose what the provider fetches: refused.
      execute: () =>
        toolContent([{ type: 'image', mediaType: 'image/png', url: 'https://example.test/c.png' }]),
    }
    const { model, requests } = scriptedModel([
      calls('plot_sales', 'fetch_chart'),
      answer('Sales peak in June.'),
    ])
    const agent = defineAgent({
      name: 'analyst',
      model,
      tools: [plot, fetchChart],
      budget: { maxSteps: 2 },
    })

    const events: AgentEvent[] = []
    for await (const event of agent.run('How did sales go?')) events.push(event)
    const [chart, fetched] = results(events)

    expect(chart).toEqual({
      callId: 'c1',
      name: 'plot_sales',
      kind: 'content',
      output: { months: 12 },
      content: [{ type: 'text', text: 'Monthly sales:' }, pixel],
    })
    expect(fetched).toMatchObject({ kind: 'error', output: { code: 'tool_failed' } })
    expect(JSON.stringify(fetched?.output)).toContain('tool content is inline only')
    // The next model call carries both results; a provider adapter maps the parts.
    expect(requests[1]?.messages.at(-1)).toEqual({
      role: 'tool',
      content: [
        { type: 'tool-result', ...chart },
        { type: 'tool-result', ...fetched },
      ],
    })
    expect(events.at(-1)).toEqual({
      type: 'run.finished',
      stopReason: 'end',
      output: 'Sales peak in June.',
    })

    // toolContent brands its value: a look-alike object is a plain JSON value, not tool content.
    const made = toolContent([pixel])
    expectTypeOf(made).toEqualTypeOf<ToolContent>()
    expect(made.output).toBeNull()
    expect(isToolContent(made)).toBe(true)
    expect(isToolContent({ content: [pixel], output: null })).toBe(false)
  })

  it('given a durable run whose write tool returns toolContent, when it runs, then the journal settles the call with the outcome attached, holding the output and the parts', async () => {
    const saves: Save[] = []
    const durable: SavePort = {
      journal: [],
      async save(save) {
        saves.push(save) // e.g. a row of the application's run record
        return { kind: 'ok' }
      },
    }
    const render: Tool = {
      name: 'render_chart',
      description: 'Render and file the sales chart.',
      inputSchema: { type: 'object' },
      effect: 'write',
      execute: () => toolContent([pixel], { filed: true }),
    }
    const { model } = scriptedModel([calls('render_chart'), answer('Filed.')])
    const agent = defineAgent({ name: 'filer', model, tools: [render], budget: { maxSteps: 2 } })

    const result = await agent.run('File the sales chart.', { durable }).result

    expect(result.stopReason).toBe('end')
    const settle = saves.find((save) => save.point === 'settle')
    expect(settle && 'entry' in settle ? settle.entry.outcome : undefined).toEqual({
      type: 'attached',
      value: { filed: true },
      content: [pixel],
    })
  })
})
