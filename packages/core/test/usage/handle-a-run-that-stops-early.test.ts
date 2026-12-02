// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: tell why a run stopped and react to it: a stop reason, an error tool result the model
// sees, a run.error, or a configuration mistake that throws before any run.
// Guide: docs/guides/core.md, "Failure cases".

import {
  type AgentEvent,
  defineAgent,
  LugosConfigError,
  LugosError,
  type ModelPort,
  type ModelRequest,
  type ModelStreamPart,
  type SerializableError,
  type Tool,
  type ToolErrorCode,
  type ToolResult,
} from '@lugos/core'
import type { StandardSchemaV1 } from '@standard-schema/spec'
import { describe, expect, it } from 'vitest'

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

const callTool = (callId: string, input: string, name = 'echo'): ModelStreamPart[] => [
  { type: 'tool-call', callId, name, input },
  {
    type: 'finish',
    finishReason: { unified: 'tool-calls' },
    usage: { inputTokens: 10, outputTokens: 5 },
  },
]
const answer: ModelStreamPart[] = [
  { type: 'text-delta', delta: 'Done.' },
  {
    type: 'finish',
    finishReason: { unified: 'stop' },
    usage: { inputTokens: 10, outputTokens: 2 },
  },
]

// A Standard Schema validator, as a schema library provides one: it accepts { text: string }.
const textInput: StandardSchemaV1<unknown, { text: string }> = {
  '~standard': {
    version: 1,
    vendor: 'example',
    validate: (value) =>
      typeof value === 'object' &&
      value !== null &&
      'text' in value &&
      typeof value.text === 'string'
        ? { value: { text: value.text } }
        : { issues: [{ message: 'text must be a string' }] },
  },
}
const echo: Tool<{ text: string }> = {
  name: 'echo',
  description: 'Echo a text.',
  inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
  validate: textInput,
  effect: 'read',
  execute: (input) => input.text,
}

async function eventsOf(run: AsyncIterable<AgentEvent>): Promise<AgentEvent[]> {
  const events: AgentEvent[] = []
  for await (const event of run) events.push(event)
  return events
}

const terminal = (event: AgentEvent | undefined) =>
  event?.type === 'run.finished' || event?.type === 'run.error'

describe('handle a run that stops early', () => {
  it('given a model that keeps asking for tools and maxSteps: 2, when it runs, then the model is called exactly twice and the run ends with max_steps', async () => {
    const { model, requests } = scriptedModel([
      callTool('c1', '{"text":"a"}'),
      callTool('c2', '{"text":"b"}'),
      callTool('c3', '{"text":"c"}'),
    ])
    const looping = defineAgent({ name: 'looping', model, tools: [echo], budget: { maxSteps: 2 } })

    const run = looping.run('Go.')
    const events = await eventsOf(run)

    expect(requests).toHaveLength(2)
    expect(events.filter((event) => event.type === 'tool.result')).toHaveLength(2)
    expect(events.at(-1)).toEqual({ type: 'run.finished', stopReason: 'max_steps' })
    expect((await run.result).stopReason).toBe('max_steps')
  })

  it('given a request that cannot fit the input tokens left, when the run starts, then the model is never called and the run ends with budget, charged nothing', async () => {
    const { model, requests } = scriptedModel([answer])
    const tight = defineAgent({ name: 'tight', model, budget: { maxSteps: 4, maxInputTokens: 10 } })

    const result = await tight.run('A question longer than ten tokens.').result

    expect(requests).toHaveLength(0)
    expect(result).toEqual({ stopReason: 'budget', usage: { inputTokens: 0, outputTokens: 0 } })
  })

  it('given a signal aborted before the run starts, when it runs, then it emits run.started then run.finished aborted, with no step and no model call', async () => {
    const { model, requests } = scriptedModel([answer])
    const agent = defineAgent({ name: 'gone', model, budget: { maxSteps: 4 } })
    const leave = new AbortController()
    leave.abort()

    const events = await eventsOf(agent.run('Hi', { signal: leave.signal }))

    expect(events.map((event) => event.type)).toEqual(['run.started', 'run.finished'])
    expect(events.at(-1)).toEqual({ type: 'run.finished', stopReason: 'aborted' })
    expect(requests).toHaveLength(0)
  })

  it('given model mistakes (an unknown tool, input that is not JSON, input the validator refuses) and a tool that throws, when they run, then each goes back to the model as an error tool result and the run goes on', async () => {
    const broken: Tool = {
      name: 'broken',
      description: 'Always fails.',
      inputSchema: { type: 'object' },
      effect: 'read',
      execute() {
        throw new TypeError('the warehouse is closed')
      },
    }
    const { model, requests } = scriptedModel([
      [
        { type: 'tool-call', callId: 'c1', name: 'delete_everything', input: '{}' },
        { type: 'tool-call', callId: 'c2', name: 'echo', input: '{not json' },
        { type: 'tool-call', callId: 'c3', name: 'echo', input: '{"text":42}' },
        { type: 'tool-call', callId: 'c4', name: 'broken', input: '{}' },
        { type: 'tool-call', callId: 'c5', name: 'echo', input: '{"text":"fine"}' },
        { type: 'finish', finishReason: { unified: 'tool-calls' } },
      ],
      answer,
    ])
    const sloppy = defineAgent({
      name: 'sloppy',
      model,
      tools: [echo, broken],
      budget: { maxSteps: 4 },
    })

    const run = sloppy.run('Go.')
    const results = (await eventsOf(run)).flatMap((event) =>
      event.type === 'tool.result' ? [event.result] : [],
    )

    const error = (
      callId: string,
      name: string,
      code: ToolErrorCode,
      message: string,
    ): ToolResult => ({
      callId,
      name,
      kind: 'error',
      output: { code, message },
    })
    const expected: ToolResult[] = [
      error('c1', 'delete_everything', 'unknown_tool', 'Unknown tool: delete_everything'),
      error('c2', 'echo', 'input_invalid', 'Invalid input: not valid JSON'),
      error('c3', 'echo', 'input_invalid', 'Invalid input: text must be a string'),
      error('c4', 'broken', 'tool_failed', 'TypeError: the warehouse is closed'),
      { callId: 'c5', name: 'echo', kind: 'value', output: 'fine' },
    ]
    expect(results).toEqual(expected)
    expect(requests[1]?.messages.at(-1)).toEqual({
      role: 'tool',
      content: expected.map((result) => ({ type: 'tool-result', ...result })),
    })
    expect((await run.result).stopReason).toBe('end')
  })

  it('given a reply cut short by its output limit, when the stream ends, then the run ends with run.error model_incomplete, the reply is charged and its tool call does not run', async () => {
    let executed = 0
    const counted: Tool = {
      name: 'echo',
      description: 'Count the executions.',
      inputSchema: { type: 'object' },
      effect: 'read',
      execute: () => ++executed,
    }
    const { model } = scriptedModel([
      [
        { type: 'text-delta', delta: 'Your order is' },
        { type: 'tool-call', callId: 'c1', name: 'echo', input: '{"text":"x"}' },
        {
          type: 'finish',
          finishReason: { unified: 'length' },
          usage: { inputTokens: 9, outputTokens: 50 },
        },
      ],
    ])
    const cut = defineAgent({ name: 'cut', model, tools: [counted], budget: { maxSteps: 4 } })

    const run = cut.run('Where is my order?')
    const events = await eventsOf(run)
    const result = await run.result

    expect(events.slice(-2)).toEqual([
      { type: 'usage', usage: { inputTokens: 9, outputTokens: 50 } },
      {
        type: 'run.error',
        error: {
          name: 'LugosError',
          message: 'the model reply is incomplete (finish reason: length)',
          code: 'model_incomplete',
        },
      },
    ])
    expect(executed).toBe(0)
    expect(result.stopReason).toBeUndefined()
    expect(result.error?.code).toBe('model_incomplete')
    expect(result.usage).toEqual({ inputTokens: 9, outputTokens: 50 })
  })

  it('given a stream that ends without a finish part, when it ends, then the run ends with run.error model_incomplete and the reply is charged at its worst case', async () => {
    const { model, requests } = scriptedModel([[{ type: 'text-delta', delta: 'Your order is' }]])
    const agent = defineAgent({ name: 'cut', model, budget: { maxSteps: 4, maxOutputTokens: 30 } })

    const result = await agent.run('Where is my order?').result

    expect(requests).toHaveLength(1)
    expect(result.error).toEqual({
      name: 'LugosError',
      message: 'the model reply is incomplete (no finish part)',
      code: 'model_incomplete',
    })
    expect(result.usage).toMatchObject({ outputTokens: 30, estimated: true })
  })

  it('given a model call that fails with a coded error, when the run handles it, then result resolves with that error as a serializable value, it does not reject', async () => {
    const failing: ModelPort = {
      id: 'test:down',
      // biome-ignore lint/correctness/useYield: the model fails before its first part
      async *stream() {
        throw new LugosError('rate_limited', 'too many requests, retry in 30 s')
      },
    }
    const agent = defineAgent({ name: 'unlucky', model: failing, budget: { maxSteps: 4 } })

    const run = agent.run('Hi')
    const events = await eventsOf(run)
    const error: SerializableError | undefined = (await run.result).error

    const expected = {
      name: 'LugosError',
      message: 'too many requests, retry in 30 s',
      code: 'rate_limited',
    }
    expect(error).toEqual(expected)
    expect(events.at(-1)).toEqual({ type: 'run.error', error: expected })
    // The request may have reached the provider, so the model call is charged at its worst case.
    expect(events.at(-2)).toMatchObject({ type: 'usage', usage: { estimated: true } })

    // A stream that reports an error part ends the same way, and nothing after it is read.
    const cut = scriptedModel([
      [
        { type: 'error', error: new Error('connection reset') },
        { type: 'text-delta', delta: 'late' },
      ],
    ])
    const after = await eventsOf(
      defineAgent({ name: 'cut', model: cut.model, budget: { maxSteps: 1 } }).run('Hi'),
    )
    expect(after.at(-1)).toEqual({
      type: 'run.error',
      error: { name: 'Error', message: 'connection reset' },
    })
    expect(after.some((event) => event.type === 'text.delta')).toBe(false)
  })

  it('given any way a run ends, when it ends, then exactly one terminal event is emitted, and it is the last one', async () => {
    const leave = new AbortController()
    leave.abort()
    const runs = [
      defineAgent({
        name: 'end',
        model: scriptedModel([answer]).model,
        budget: { maxSteps: 1 },
      }).run('a'),
      defineAgent({
        name: 'steps',
        model: scriptedModel([callTool('c', '{"text":"a"}')]).model,
        tools: [echo],
        budget: { maxSteps: 1 },
      }).run('b'),
      defineAgent({
        name: 'abort',
        model: scriptedModel([answer]).model,
        budget: { maxSteps: 1 },
      }).run('c', {
        signal: leave.signal,
      }),
      defineAgent({ name: 'error', model: scriptedModel([]).model, budget: { maxSteps: 1 } }).run(
        'd',
      ),
    ]
    for (const run of runs) {
      const events = await eventsOf(run)
      expect(events.filter(terminal)).toHaveLength(1)
      expect(terminal(events.at(-1))).toBe(true)
    }
  })

  it('given a configuration that can never work, when defineAgent is called, then it throws LugosConfigError with code config_invalid, before any run', () => {
    const { model } = scriptedModel([])
    const twin: Tool = {
      name: 'echo',
      description: 'Another tool with the same name.',
      inputSchema: { type: 'object' },
      effect: 'read',
      execute: () => null,
    }
    const mistakes: (() => unknown)[] = [
      () => defineAgent({ name: 'a', model, budget: { maxSteps: 0 } }),
      () => defineAgent({ name: 'a', model, budget: { maxSteps: 1.5 } }),
      () => defineAgent({ name: 'a', model, budget: { maxSteps: 2, maxInputTokens: -1 } }),
      () => defineAgent({ name: 'a', model, budget: { maxSteps: 2, maxOutputTokens: 2.5 } }),
      () => defineAgent({ name: 'a', model, budget: { maxSteps: 2, maxInputTokens: 0.5 } }),
      () => defineAgent({ name: 'a', model, budget: { maxSteps: 2 }, maxParallelTools: 0 }),
      () => defineAgent({ name: 'a', model, budget: { maxSteps: 2 }, tools: [echo, twin] }),
      // Limits computed by the application can be NaN or Infinity: they are refused too.
      ...[Number.NaN, Number.POSITIVE_INFINITY].flatMap((limit) => [
        () => defineAgent({ name: 'a', model, budget: { maxSteps: limit } }),
        () => defineAgent({ name: 'a', model, budget: { maxSteps: 2, maxInputTokens: limit } }),
        () => defineAgent({ name: 'a', model, budget: { maxSteps: 2, maxOutputTokens: limit } }),
      ]),
    ]
    for (const mistake of mistakes) {
      let thrown: unknown
      try {
        mistake()
      } catch (error) {
        thrown = error
      }
      expect(thrown).toBeInstanceOf(LugosConfigError)
      expect(thrown).toBeInstanceOf(LugosError)
      expect(thrown).toMatchObject({ name: 'LugosConfigError', code: 'config_invalid' })
    }
    expect(mistakes[6]).toThrow('two tools are named echo')
    // Valid limits define an agent: zero token limits are allowed, as is maxParallelTools: 1.
    expect(() =>
      defineAgent({
        name: 'b',
        model,
        tools: [echo],
        maxParallelTools: 1,
        budget: { maxSteps: 1, maxInputTokens: 0, maxOutputTokens: 0 },
      }),
    ).not.toThrow()
  })
})
