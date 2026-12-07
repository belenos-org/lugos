// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// A local scripted model for core tests: the core's tests may not import @lugos/testing.
import type {
  Clock,
  IdGen,
  ModelPort,
  ModelRequest,
  ModelStreamPart,
  Tool,
} from '../../src/index.ts'

export type ScriptedModel = ModelPort & { readonly requests: readonly ModelRequest[] }

/** Each model call consumes one turn of the script; a call past the script throws. */
export function scriptedModel(turns: readonly (readonly ModelStreamPart[])[]): ScriptedModel {
  const requests: ModelRequest[] = []
  return {
    id: 'test:scripted',
    requests,
    async *stream(request) {
      const turn = turns[requests.length]
      requests.push(request)
      if (turn === undefined) throw new Error(`unscripted model call ${requests.length}`)
      yield* turn
    },
  }
}

/** A text reply streamed in the given deltas, with reported usage. */
export function textTurn(deltas: readonly string[], inputTokens = 10, outputTokens = 5) {
  return [
    ...deltas.map((delta) => ({ type: 'text-delta' as const, delta })),
    {
      type: 'finish' as const,
      finishReason: { unified: 'stop' as const },
      usage: { inputTokens, outputTokens },
    },
  ]
}

export function fixedClock(start = 0, step = 1): Clock {
  let time = start - step
  return { now: () => (time += step) }
}

export function sequentialIds(prefix = 'id-'): IdGen {
  let count = 0
  return { next: () => `${prefix}${++count}` }
}

/** A model reply that requests the given tool calls, with reported usage. */
export function toolTurn(
  calls: readonly (readonly [callId: string, name: string, input: string])[],
) {
  return [
    ...calls.map(([callId, name, input]) => ({ type: 'tool-call' as const, callId, name, input })),
    {
      type: 'finish' as const,
      finishReason: { unified: 'tool-calls' as const },
      usage: { inputTokens: 10, outputTokens: 5 },
    },
  ]
}

/** A Standard Schema validator: `check` returns the output, or undefined to report `message`. */
export function schema<Output>(
  check: (value: unknown) => Output | undefined,
  message: string,
  async = false,
): NonNullable<Tool<Output>['validate']> {
  return {
    '~standard': {
      version: 1,
      vendor: 'test',
      validate(value) {
        const output = check(value)
        const result = output === undefined ? { issues: [{ message }] } : { value: output }
        return async ? Promise.resolve(result) : result
      },
    },
  }
}

/** A promise settled from outside, so that tests order completions without timers. */
export function deferred<T = void>() {
  let resolve: (value: T) => void = () => {}
  const promise = new Promise<T>((settle) => {
    resolve = settle
  })
  return { promise, resolve }
}
