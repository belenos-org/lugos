# @lugos/testing

> **Status: pre-alpha, not published.** The M1 API is in progress.

## Purpose

Deterministic test helpers for lugos and for code built on it. This release provides network denial for test suites and record/replay of HTTP exchanges as JSON cassettes, so that tests run offline and never stub `fetch` by hand.

## Install

Not published yet. Once it is published:

```sh
bun add -d @lugos/testing
```

## Example

```ts
import { recordReplay } from '@lugos/testing'
import { denyNetwork } from '@lugos/testing/deny-network'

const denial = denyNetwork()
const replay = recordReplay({ dir: 'test/cassettes/chat', mode: 'replay' })

// Pass `replay` wherever an adapter accepts a fetch function.
const response = await replay('https://api.example.invalid/v1/chat', {
  method: 'POST',
  body: JSON.stringify({ prompt: 'hi' }),
})
console.log(response.status, denial.attempts.length) // 0 attempts: the global fetch was not used
denial.restore()
```

## API surface

| Export | Entry point | Description |
|---|---|---|
| `denyNetwork()` | `@lugos/testing/deny-network` | Replaces the global `fetch`, `WebSocket` and `EventSource` with stand-ins that refuse and record each attempt. Returns `{ attempts, restore }`. Instances stack; restore them in reverse order. Nothing is patched on import. |
| `NetworkDenial`, `NetworkAttempt` | `@lugos/testing/deny-network` | The returned handle and one refused attempt (`api`, `target`). |
| `recordReplay({ dir, mode, fetch? })` | `@lugos/testing` | Returns a fetch function backed by the cassettes in `dir`; it never patches the global `fetch`. `replay` serves the first unused cassette that matches the method, URL and normalized body (JSON keys sorted), and rejects when none matches. `record` calls `fetch` (default: the global one) and writes one file per exchange, `<nnn>-<method>-<path>.json`. |
| `Cassette`, `Fetch`, `RecordReplayOptions` | `@lugos/testing` | The cassette file format, the fetch shape and the options. |
| `findKeyLike(text)` | `@lugos/testing` | The key-like strings in `text`: bearer tokens, `sk-` keys, UUID-shaped keys, long hex or base64 strings. |

Recording replaces `Authorization`, `api-key`, token and cookie headers, and every key-like value in URLs, bodies and headers, with `[REDACTED]`. Requests match after the same redaction.

## Non-goals

- No telemetry and no network call of its own: only `record` mode reaches a service, through the fetch function you pass or the global one.
- No global `fetch` patching for replay, and no streaming fidelity: recorded bodies are text, replayed in one piece.
- `record` mode overwrites files with the same name but does not delete stale cassettes: record into an empty folder.

## Licence

CeCILL-C v1.0 (`CECILL-C`). See the repository's `LICENSE` file.
