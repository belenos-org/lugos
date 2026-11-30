// SPDX-License-Identifier: CECILL-C
// Scripted agents for the AG-UI tests: fixed clocks and ids, offline models, and the events of
// one run collected in order.
import type {
  AgentConfig,
  AgentEvent,
  ModelPort,
  ModelStreamPart,
  PriceTable,
  Tool,
} from '@lugos/core'
import { defineAgent, LugosError } from '@lugos/core'
import { type FakeModel, fakeModel, fixedClock, sequentialIds } from '@lugos/testing'

export const PRICES: PriceTable = {
  'fake:model': { currency: 'EUR', inputPerMillion: 1, outputPerMillion: 2 },
}

/**
 * A reply that streams `deltas`, calls `calls` (name and input text), then finishes with
 * `usage`, or without any reported usage when it is `null`.
 */
export function reply(
  deltas: readonly string[],
  calls: readonly {
    readonly callId: string
    readonly name: string
    readonly input?: string
  }[] = [],
  usage: { readonly inputTokens: number; readonly outputTokens: number } | null = {
    inputTokens: 10,
    outputTokens: 5,
  },
): ModelStreamPart[] {
  return [
    ...deltas.map((delta): ModelStreamPart => ({ type: 'text-delta', delta })),
    ...calls.map(
      ({ callId, name, input }): ModelStreamPart => ({
        type: 'tool-call',
        callId,
        name,
        input: input ?? '{}',
      }),
    ),
    {
      type: 'finish',
      finishReason: { unified: calls.length > 0 ? 'tool-calls' : 'stop' },
      ...(usage === null ? {} : { usage }),
    },
  ]
}

/** A reply whose model call fails with a `provider_error` whose message is `message`. */
export function failure(message: string, requestSent: boolean): ModelStreamPart[] {
  return [{ type: 'error', error: new LugosError('provider_error', message), requestSent }]
}

/** A read tool that returns `output`, or throws an error with `throws` as its message. */
export function tool(name: string, output: unknown = { ok: true }, throws?: string): Tool {
  return {
    name,
    description: `The ${name} tool.`,
    inputSchema: { type: 'object' },
    effect: 'read',
    execute: () => {
      if (throws !== undefined) throw new Error(throws)
      return output
    },
  }
}

type Setup = Partial<Omit<AgentConfig, 'model' | 'name' | 'output'>>

/** An agent over a scripted model, with a fixed clock, sequential ids and the price table. */
export function scripted(script: readonly (readonly ModelStreamPart[])[], setup: Setup = {}) {
  const model = fakeModel(script)
  return { model, agent: agentOver(model, setup) }
}

/** An agent over `model`, with a fixed clock, sequential ids and the price table. */
export function agentOver(model: ModelPort | FakeModel, setup: Setup = {}) {
  return defineAgent({
    name: 'assistant',
    model,
    budget: { maxSteps: 5 },
    prices: PRICES,
    clock: fixedClock(0),
    ids: sequentialIds('lugos-'),
    ...setup,
  })
}

/**
 * A model that streams `delta`, then calls `abort` and, like any port whose signal fired,
 * rejects with the signal's reason.
 */
export function abortingModel(delta: string, abort: () => void): ModelPort {
  return {
    id: 'fake:model',
    async *stream(request) {
      yield { type: 'text-delta', delta }
      abort()
      if (request.signal.aborted) throw request.signal.reason
      yield { type: 'finish', finishReason: { unified: 'stop' } }
    },
  }
}

/** Every event of a run, in order. */
export async function collect(run: AsyncIterable<AgentEvent>): Promise<AgentEvent[]> {
  const events: AgentEvent[] = []
  for await (const event of run) events.push(event)
  return events
}
