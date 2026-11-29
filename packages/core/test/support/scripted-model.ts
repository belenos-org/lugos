// SPDX-License-Identifier: CECILL-C
// A local scripted model for core tests: the core's tests may not import @lugos/testing.
import type { Clock, IdGen, ModelPort, ModelRequest, ModelStreamPart } from '../../src/index.ts'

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
