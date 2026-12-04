// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Shorthands for writing scenarios: the scripted turns the reference's core tests use.
import type {
  JournalEntry,
  ModelStreamPart,
  ReportedUsage,
  Save,
  SavePort,
  Tool,
} from '@lugos/core'

export type Turn = readonly ModelStreamPart[]

/** A text reply streamed in the given deltas, with reported usage. */
export function textTurn(deltas: readonly string[], inputTokens = 10, outputTokens = 5): Turn {
  return [
    ...deltas.map((delta): ModelStreamPart => ({ type: 'text-delta', delta })),
    { type: 'finish', finishReason: { unified: 'stop' }, usage: { inputTokens, outputTokens } },
  ]
}

/** A reply that requests the given tool calls, with reported usage. */
export function toolTurn(
  calls: readonly (readonly [callId: string, name: string, input: string])[],
  usage: ReportedUsage = { inputTokens: 10, outputTokens: 5 },
): Turn {
  return [
    ...calls.map(
      ([callId, name, input]): ModelStreamPart => ({
        type: 'tool-call',
        callId,
        name,
        input,
      }),
    ),
    { type: 'finish', finishReason: { unified: 'tool-calls' }, usage },
  ]
}

/** The clock and ids of the core's tests: `fixedClock(0, 1)` and `sequentialIds('id-')`. */
export const CORE_SETTINGS = { clock: { start: 0, step: 1 }, ids: { prefix: 'id-' } } as const

/** The id of the core tests' scripted model. */
export const SCRIPTED = 'test:scripted'

/** A stub tool's fixed fields: its description and an empty object schema. */
export const stub = (name: string, effect: 'read' | 'write' | 'external' = 'read') =>
  ({
    name,
    description: `The ${name} tool.`,
    inputSchema: { type: 'object' },
    effect,
  }) as const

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

/** A promise settled from outside, so that a scenario orders things without timers. */
export function deferred<T = void>() {
  let resolve: (value: T) => void = () => {}
  const promise = new Promise<T>((settle) => {
    resolve = settle
  })
  return { promise, resolve }
}

/** A save port that answers `ok` to every save and keeps them, starting from `journal`. */
export function savePort(journal: readonly JournalEntry[] = []): SavePort & {
  readonly saves: Save[]
} {
  const saves: Save[] = []
  return {
    journal,
    saves,
    save(save) {
      saves.push(save)
      return Promise.resolve({ kind: 'ok' })
    },
  }
}
