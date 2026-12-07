// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Request ids unique across connections (ADR 0010, amendment of 2026-12-02, after the judge): MCP
// 2026-07-28 requires a retry's JSON-RPC id to differ from the first request's, and the SDK
// numbers each client's requests from 0, so a retry after a restart would repeat the first id.

/**
 * The SDK's transport interface, as far as the wrapper uses it, without naming SDK types: `M` is
 * a JSON-RPC message, `O` the send options, `E` what comes with a received message.
 */
export type Wire<M extends object, O, E> = {
  start(): Promise<void>
  close(): Promise<void>
  send(message: M, options?: O): Promise<void>
  readonly hasPerRequestStream?: boolean
  sessionId?: string | undefined
  onclose?: (() => void) | undefined
  onerror?: ((error: Error) => void) | undefined
  onmessage?: ((message: M, extra?: E) => void) | undefined
  setProtocolVersion?: ((version: string) => void) | undefined
  setSupportedProtocolVersions?: ((versions: string[]) => void) | undefined
}

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** The request's id, and a cancellation's `requestId`, behind the connection's tag. */
function tagged<M extends object>(message: M, tag: string): M {
  if (!('method' in message)) return message
  if ('id' in message) return { ...message, id: tag + JSON.stringify(message.id) }
  const params = 'params' in message ? message.params : undefined
  if (message.method !== 'notifications/cancelled' || !isRecord(params)) return message
  if (!('requestId' in params)) return message
  return { ...message, params: { ...params, requestId: tag + JSON.stringify(params.requestId) } }
}

/** A response's id as the SDK issued it; any other message unchanged. */
function untagged<M extends object>(message: M, tag: string): M {
  if ('method' in message || !('id' in message)) return message
  const { id } = message
  if (typeof id !== 'string' || !id.startsWith(tag)) return message
  const original: unknown = JSON.parse(id.slice(tag.length))
  return typeof original === 'string' || typeof original === 'number'
    ? { ...message, id: original }
    : message
}

/** `inner`, with each outgoing request id prefixed by `tag` and each response's id restored. */
export function distinctIds<M extends object, O, E>(
  inner: Wire<M, O, E>,
  tag: string,
): Wire<M, O, E> {
  const outer: Wire<M, O, E> = {
    start: () => inner.start(),
    close: () => inner.close(),
    send: (message, options) => inner.send(tagged(message, tag), options),
    get hasPerRequestStream() {
      return inner.hasPerRequestStream === true
    },
    get sessionId() {
      return inner.sessionId
    },
    setProtocolVersion: (version) => inner.setProtocolVersion?.(version),
    setSupportedProtocolVersions: (versions) => inner.setSupportedProtocolVersions?.(versions),
  }
  inner.onclose = () => outer.onclose?.()
  inner.onerror = (error) => outer.onerror?.(error)
  inner.onmessage = (message, extra) => outer.onmessage?.(untagged(message, tag), extra)
  return outer
}
