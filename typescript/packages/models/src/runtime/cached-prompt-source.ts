// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
import { type Clock, LugosConfigError } from '@lugos/core'
import type { Prompt, PromptRef, PromptSource } from './prompt-source.ts'

export type CachedPromptSourceOptions = {
  /** How long a prompt fetched by label or bare name stays fresh, in ms; a version never expires. */
  readonly maxAgeMs: number
  /** Measures the age of entries; lugos reads no clock of its own. */
  readonly clock: Clock
  /**
   * A caller-bundled prompt for a miss whose source call fails, returned unmodified and never
   * cached. Not used for `prompt_not_found`, `config_invalid`, or once the caller's signal aborts.
   */
  readonly fallback?: (ref: PromptRef) => Prompt | Promise<Prompt>
  /** Receives each source failure that no caller sees: a failed revalidation, or a miss answered by `fallback`. */
  readonly onError?: (error: unknown) => void
}

/** Settles as `promise`, or rejects with `signal.reason` once `signal` aborts, leaving `promise` running. */
function race<T>(promise: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (signal === undefined) return promise
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason)
    signal.addEventListener('abort', abort, { once: true })
    void promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort))
  })
}

const answered = (error: unknown) =>
  ['prompt_not_found', 'config_invalid'].includes(
    String(typeof error === 'object' && error !== null && Reflect.get(error, 'code')),
  )

/**
 * A prompt source that caches what `source` resolves, by reference: a version forever, a label
 * or a bare name for `maxAgeMs`, then served stale while one revalidation runs. Concurrent misses
 * of one reference share one source call, which receives no signal: each caller races its own.
 * Failures are never cached, and the cache grows by one entry per distinct reference.
 */
export function cachedPromptSource(
  source: PromptSource,
  options: CachedPromptSourceOptions,
): PromptSource {
  const { maxAgeMs, clock, fallback, onError } = options
  if (!(Number.isFinite(maxAgeMs) && maxAgeMs >= 0)) {
    throw new LugosConfigError(
      `cachedPromptSource: maxAgeMs must be a finite number ≥ 0, got ${maxAgeMs}`,
    )
  }
  const entries = new Map<string, { readonly prompt: Prompt; readonly at: number }>()
  const flights = new Map<string, Promise<Prompt>>()
  const fetch = (key: string, ref: PromptRef): Promise<Prompt> => {
    const running = flights.get(key)
    if (running !== undefined) return running
    const flight = (async () => source.get(ref))()
      .then((prompt) => {
        entries.set(key, { prompt, at: clock.now() })
        return prompt
      })
      .finally(() => flights.delete(key))
    flights.set(key, flight)
    return flight
  }
  return {
    async get(ref, { signal } = {}) {
      signal?.throwIfAborted()
      if (ref.version !== undefined && ref.label !== undefined) {
        throw new LugosConfigError(
          'cachedPromptSource: a reference names a version or a label, not both',
        )
      }
      const key = JSON.stringify([ref.name, ref.version ?? null, ref.label ?? null])
      const entry = entries.get(key)
      if (entry !== undefined) {
        const stale = ref.version === undefined && clock.now() - entry.at >= maxAgeMs
        if (stale && !flights.has(key)) {
          // No one awaits a revalidation: a throwing `onError` is swallowed.
          fetch(key, ref)
            .catch((error: unknown) => onError?.(error))
            .catch(() => {})
        }
        return entry.prompt
      }
      try {
        return await race(fetch(key, ref), signal)
      } catch (error) {
        if (signal?.aborted) throw signal.reason
        if (fallback === undefined || answered(error)) throw error
        onError?.(error)
        return fallback(ref)
      }
    },
  }
}
