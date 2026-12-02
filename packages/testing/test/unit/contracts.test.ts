// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Unit tests of modelPortContract: each case fails on the violation it names, and only on it.
import type { ModelPort, ModelStreamPart } from '@lugos/core'
import { describe, expect, it } from 'vitest'
import { modelPortContract, modelPortScenarios } from '../../src/contracts.ts'
import { fakeModel } from '../../src/index.ts'

const ORDERING = 'its last part is its only finish or error part'
const TOOL_CALL = 'whose input is a string'
const ABORT = 'iteration rejects with that reason'
const ID = 'provider:model'

/** The failure messages of the cases whose name contains `fragment`, for ports built by `makePort`. */
async function failures(makePort: Parameters<typeof modelPortContract>[0], fragment: string) {
  const cases = modelPortContract(makePort).filter((c) => c.name.includes(fragment))
  expect(cases.length).toBeGreaterThan(0)
  const messages = await Promise.all(
    cases.map(({ run }) =>
      run().then(
        () => undefined,
        (error: unknown) => (error instanceof Error ? error.message : String(error)),
      ),
    ),
  )
  return messages.filter((message) => message !== undefined)
}

const scripted =
  (edit: (reply: readonly ModelStreamPart[]) => ModelStreamPart[], id = 'fake:model') =>
  (scenario: (typeof modelPortScenarios)[number]) =>
    fakeModel([edit(scenario.reply)], { id })

const finish: ModelStreamPart = { type: 'finish', finishReason: { unified: 'stop' } }

describe('modelPortScenarios', () => {
  it('fixes a text reply and a reply with one forced tool call, without a signal', () => {
    const [text, tool] = modelPortScenarios
    expect(text?.request.tools).toEqual([])
    expect(tool?.request.toolChoice).toEqual({ type: 'tool', name: 'get_weather' })
    expect(tool?.request.tools.map((t) => t.name)).toEqual(['get_weather'])
    for (const scenario of modelPortScenarios) expect('signal' in scenario.request).toBe(false)
  })

  it('starts the tool-call reply with a provider-data part, as a model that thinks before a tool call', () => {
    const tool = modelPortScenarios.find((scenario) => scenario.name === 'tool-call reply')
    expect(tool?.reply.map((part) => part.type)).toEqual(['provider-data', 'tool-call', 'finish'])
  })
})

describe('modelPortContract', () => {
  it('names each case once', () => {
    const names = modelPortContract(scripted((reply) => [...reply])).map((c) => c.name)
    expect(new Set(names).size).toBe(names.length)
  })

  it('accepts an error part as the terminal part', async () => {
    const endsWithError = scripted((reply) => [
      ...reply.filter((part) => part.type !== 'finish'),
      { type: 'error', error: 'overloaded' },
    ])
    expect(await failures(endsWithError, ORDERING)).toEqual([])
  })

  it.each([
    [
      'no terminal part',
      (reply: readonly ModelStreamPart[]) => reply.filter((p) => p.type !== 'finish'),
    ],
    ['two finish parts', (reply: readonly ModelStreamPart[]) => [...reply, finish]],
    [
      'a finish then an error part',
      (reply: readonly ModelStreamPart[]) => [...reply, { type: 'error', error: 'x' } as const],
    ],
  ])('fails the ordering case on %s', async (_name, edit) => {
    const messages = await failures(scripted(edit), ORDERING)
    expect(messages).toHaveLength(modelPortScenarios.length)
    for (const message of messages) expect(message).toMatch(/finish or error/)
  })

  it('fails the tool-call case when the tool-call scenario yields no tool-call part', async () => {
    const noToolCall = scripted((reply) => reply.filter((p) => p.type !== 'tool-call'))
    expect(await failures(noToolCall, TOOL_CALL)).toEqual([
      expect.stringMatching(/no tool-call part/),
    ])
  })

  it('passes the abort case for a port that rejects with the reason before any part', async () => {
    expect(
      await failures(
        scripted((reply) => [...reply]),
        ABORT,
      ),
    ).toEqual([])
  })

  it('passes the abort case for a port that yields a provider-data part before the reason', async () => {
    const port: ModelPort = {
      id: 'p:m',
      async *stream(request) {
        yield { type: 'provider-data', source: 'p/p', data: { sig: 'x' } }
        request.signal.throwIfAborted()
        yield finish
      },
    }
    expect(await failures(() => port, ABORT)).toEqual([])
  })

  const ports: [string, ModelPort][] = [
    [
      'ignores the signal',
      {
        id: 'p:m',
        async *stream() {
          yield { type: 'text-delta', delta: 'x' }
          yield finish
        },
      },
    ],
    [
      'wraps the reason',
      {
        id: 'p:m',
        async *stream(request) {
          if (request.signal.aborted) throw new Error('wrapped', { cause: request.signal.reason })
          yield finish
        },
      },
    ],
    [
      'rejects with the reason after a text-delta',
      {
        id: 'p:m',
        async *stream(request) {
          yield { type: 'text-delta', delta: 'x' }
          request.signal.throwIfAborted()
          yield finish
        },
      },
    ],
  ]
  it.each(ports)('fails the abort case for a port that %s', async (_name, port) => {
    expect(await failures(() => port, ABORT)).toHaveLength(1)
  })

  it.each(['', 'model', ':model', 'provider:', 'my provider:model'])(
    'fails the id case for the id %j',
    async (id) => {
      expect(
        await failures(
          scripted((reply) => [...reply], id),
          ID,
        ),
      ).toHaveLength(1)
    },
  )

  it.each(['openai-compatible:gpt-4o-mini', 'local:llama3:8b'])('accepts the id %j', async (id) => {
    expect(
      await failures(
        scripted((reply) => [...reply], id),
        ID,
      ),
    ).toEqual([])
  })
})
