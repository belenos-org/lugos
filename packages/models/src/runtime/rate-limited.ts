// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
import type { ModelPort, ModelRequest, ReportedUsage } from '@lugos/core'

/** The caller's limiter. lugos sets no rate, bucket, estimate or wait policy. */
export type RateLimiter = {
  /**
   * Settles when the model call may start; on abort, rejects with `signal.reason`. It may return
   * a `release`, called exactly once when the stream ends or the signal aborts.
   */
  // biome-ignore lint/suspicious/noConfusingVoidType: so that an `async acquire() {}` with no release fits
  acquire(request: ModelRequest, signal: AbortSignal): Promise<void | (() => void)>
  /** Receives a `finish` part's usage, when it has one, before that part is yielded. */
  record?(usage: ReportedUsage, request: ModelRequest): void
}

/**
 * A port that waits for `limiter.acquire` before calling `port`, and calls the `release` it
 * returns exactly once: when the stream ends in any way, an early `break` included, or on the
 * signal's `abort` event, whichever comes first. `id` is the port's.
 */
export function rateLimited(port: ModelPort, limiter: RateLimiter): ModelPort {
  return {
    id: port.id,
    async *stream(request) {
      const { signal } = request
      const acquired = await limiter.acquire(request, signal)
      let released = false
      const release = () => {
        if (released) return
        released = true
        if (typeof acquired === 'function') acquired()
      }
      /** No one awaits the `abort` event: a `release` that throws there is swallowed. */
      const onAbort = () => {
        try {
          release()
        } catch {}
      }
      try {
        signal.throwIfAborted()
        signal.addEventListener('abort', onAbort, { once: true })
        for await (const part of port.stream(request)) {
          if (part.type === 'finish' && part.usage !== undefined)
            limiter.record?.(part.usage, request)
          yield part
        }
      } finally {
        signal.removeEventListener('abort', onAbort)
        release()
      }
    },
  }
}
