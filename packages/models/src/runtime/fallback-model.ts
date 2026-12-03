// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
import { LugosConfigError, type ModelPort, type ModelStreamPart } from '@lugos/core'

export type FallbackOptions = {
  /** Whether a failure before the first part moves on to the next port. Default: `retryable === true`. */
  readonly shouldFallBack?: (error: unknown) => boolean
  /** Called at each switch, with the failure and the port that failed. */
  readonly onFallBack?: (error: unknown, port: ModelPort) => void
}

/** The default predicate: the failure says a later attempt may succeed. Read structurally. */
function isRetryable(error: unknown): boolean {
  return typeof error === 'object' && error !== null && Reflect.get(error, 'retryable') === true
}

/**
 * A port that tries `ports` in order. It moves to the next port only before the first part: when
 * the current one throws, or yields an `error` part first, and `shouldFallBack` accepts the
 * failure. After any part, the stream passes through unchanged. On abort it rejects with
 * `signal.reason` and calls no other port. The last port's failure surfaces in its own form.
 * `id` is the first port's.
 */
export function fallbackModel(
  ports: readonly ModelPort[],
  options: FallbackOptions = {},
): ModelPort {
  const [primary] = ports
  if (primary === undefined) throw new LugosConfigError('fallbackModel needs at least one port')
  const shouldFallBack = options.shouldFallBack ?? isRetryable
  return {
    id: primary.id,
    async *stream(request) {
      const { signal } = request
      for (const [index, port] of ports.entries()) {
        const last = index === ports.length - 1
        let parts: AsyncIterator<ModelStreamPart>
        let first: IteratorResult<ModelStreamPart>
        try {
          parts = port.stream(request)[Symbol.asyncIterator]()
          first = await parts.next()
        } catch (error) {
          signal.throwIfAborted()
          if (last || !shouldFallBack(error)) throw error
          options.onFallBack?.(error, port)
          signal.throwIfAborted()
          continue
        }
        if (first.done === true) return
        const part = first.value
        if (part.type === 'error' && signal.aborted) {
          await parts.return?.()
          throw signal.reason
        }
        if (part.type === 'error' && !last && shouldFallBack(part.error)) {
          await parts.return?.()
          options.onFallBack?.(part.error, port)
          signal.throwIfAborted()
          continue
        }
        yield part
        yield* { [Symbol.asyncIterator]: () => parts }
        return
      }
    },
  }
}
