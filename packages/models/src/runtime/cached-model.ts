// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
import { LugosError, type ModelPort, type ModelRequest, type ModelStreamPart } from '@lugos/core'
import { isCompleteReply } from '../domain/complete-reply.ts'
import { sha256 } from './hash.ts'

/** The caller's store of complete replies, by key. lugos ships no store and no lifetime. */
export type ModelCache = {
  get(key: string): Promise<readonly ModelStreamPart[] | undefined>
  set(key: string, parts: readonly ModelStreamPart[]): Promise<void>
}

export type CachedModelOptions = {
  /** The key of a model call. Default: the SHA-256 hex of `[port.id, request without signal]`. */
  readonly key?: (request: ModelRequest) => string | Promise<string>
  /** Receives each cache failure: a rejecting `get` or `set`, or an invalid stored entry. */
  readonly onError?: (error: unknown) => void
}

/** The default key: the lowercase hex SHA-256 of `JSON.stringify([port.id, request without signal])`. */
function defaultKey(id: string, request: ModelRequest): Promise<string> {
  const { signal: _signal, ...rest } = request
  return sha256(JSON.stringify([id, rest]))
}

/**
 * A port that replays a stored reply instead of calling `port`. It stores only a complete reply
 * (a `finish` with unified `stop` or `tool-calls` as its last part, JSON provider data), starts
 * `set` when the stream ends without awaiting it, and replays with the `finish` usage set to zero. A failing
 * cache, or an invalid stored entry, is a miss reported to `onError`. `id` is the port's.
 */
export function cachedModel(
  port: ModelPort,
  cache: ModelCache,
  options: CachedModelOptions = {},
): ModelPort {
  const report = (error: unknown): undefined => {
    options.onError?.(error)
  }
  /** Runs a cache method, turning a synchronous throw into a rejection reported to `onError`. */
  const attempt = <T>(method: () => Promise<T>) => (async () => method())().catch(report)
  /** Starts `set` with no one awaiting it, so a throwing `onError` is swallowed. */
  const store = (key: string, parts: readonly ModelStreamPart[]) =>
    void attempt(() => cache.set(key, parts)).catch(() => {})
  return {
    id: port.id,
    async *stream(request) {
      const { signal } = request
      const key = await (options.key ?? ((req) => defaultKey(port.id, req)))(request)
      const stored = await attempt(() => cache.get(key))
      if (isCompleteReply(stored)) {
        for (const part of stored) {
          signal.throwIfAborted()
          yield part.type === 'finish'
            ? { ...part, usage: { inputTokens: 0, outputTokens: 0 } }
            : part
        }
        return
      }
      if (stored !== undefined) {
        report(
          new LugosError(
            'cache_entry_invalid',
            `cachedModel: the entry under key ${key} is not a complete reply`,
          ),
        )
      }
      const parts: ModelStreamPart[] = []
      for await (const part of port.stream(request)) {
        parts.push(part)
        yield part
      }
      if (isCompleteReply(parts)) store(key, parts)
    },
  }
}
