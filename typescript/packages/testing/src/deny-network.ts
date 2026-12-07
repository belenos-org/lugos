// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Refuses network access from tests (ADR 0002, section 9). Imports nothing from the core and
// patches nothing on import: only a call to denyNetwork() replaces the globals.

/** One refused network access. */
export type NetworkAttempt = {
  readonly api: 'fetch' | 'WebSocket' | 'EventSource'
  readonly target: string
}

/** An installed denial: the attempts it refused, and `restore` to put the previous globals back. */
export type NetworkDenial = {
  readonly attempts: readonly NetworkAttempt[]
  restore(): void
}

const refused = (attempt: NetworkAttempt) =>
  new Error(`denyNetwork: ${attempt.api} to ${attempt.target} refused (tests run offline)`)

/**
 * Replaces `fetch`, `WebSocket` and `EventSource` with stand-ins that record each attempt and
 * refuse it. Instances stack: `restore()` puts back whatever was installed before, so restore
 * them in reverse order. `restore()` is idempotent.
 */
export function denyNetwork(): NetworkDenial {
  const attempts: NetworkAttempt[] = []
  const deny = (api: NetworkAttempt['api'], target: string): Error => {
    const attempt = { api, target }
    attempts.push(attempt)
    return refused(attempt)
  }
  const replacements: Record<NetworkAttempt['api'], unknown> = {
    fetch: (input: string | URL | Request) =>
      Promise.reject(deny('fetch', input instanceof Request ? input.url : String(input))),
    WebSocket: function WebSocket(url: string | URL) {
      throw deny('WebSocket', String(url))
    },
    EventSource: function EventSource(url: string | URL) {
      throw deny('EventSource', String(url))
    },
  }
  const saved = Object.keys(replacements).map((name) => {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, name)
    Object.defineProperty(globalThis, name, {
      value: Reflect.get(replacements, name),
      configurable: true,
      writable: true,
    })
    return { name, descriptor }
  })
  let restored = false
  return {
    attempts,
    restore() {
      if (restored) return
      restored = true
      for (const { name, descriptor } of saved) {
        if (descriptor) Object.defineProperty(globalThis, name, descriptor)
        else Reflect.deleteProperty(globalThis, name)
      }
    },
  }
}
