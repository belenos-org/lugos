# @lugos/testing

> **Status: pre-alpha, not published.** The M1 API is in progress.

## Purpose

Deterministic test helpers for lugos and for code built on it. This release provides a scripted model, a fixed clock and sequential ids, network denial for test suites, record/replay of HTTP exchanges as JSON cassettes, and a contract suite that any `ModelPort` adapter can run, so that tests run offline, deterministically, and never stub `fetch` by hand.

## Install

Not published yet. Once it is published:

```sh
bun add -d @lugos/testing
```

## Example

A scripted model, a fixed clock and sequential ids, then the `ModelPort` contract run against the scripted model:

```ts runnable
import type { ModelStreamPart } from '@lugos/core'
import { fakeModel, fixedClock, sequentialIds } from '@lugos/testing'
import { modelPortContract } from '@lugos/testing/contracts'

const reply: ModelStreamPart[] = [
  { type: 'text-delta', delta: 'Hello' },
  { type: 'finish', finishReason: { unified: 'stop' } },
]
const model = fakeModel([reply], { id: 'fake:greeter' })
const clock = fixedClock(Date.UTC(2026, 0, 1), 1_000)
const ids = sequentialIds('run-')

const signal = new AbortController().signal
for await (const part of model.stream({
  messages: [{ role: 'user', content: [{ type: 'text', text: 'Hi' }] }],
  tools: [],
  toolChoice: 'auto',
  responseFormat: { type: 'text' },
  signal,
})) {
  console.log(part.type) // text-delta, then finish
}
console.log(model.requests.length, clock.now(), ids.next()) // 1 1767225600000 run-1

// Register each case with your test runner; `run` rejects when the port breaks the contract.
for (const { name, run } of modelPortContract((scenario) => fakeModel([scenario.reply]))) {
  await run()
  console.log('passed:', name)
}
```

Network denial and cassettes:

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
| `fakeModel(script, { id? })` | `@lugos/testing` | A `ModelPort` that answers model call *n* with turn *n* of `script` (a `Turn` is an array of stream parts), unvalidated. A model call past the script throws. Once the request's signal is aborted, iteration rejects with `signal.reason`, unwrapped, and yields nothing more. `requests` lists every received request, in order. `id` defaults to `fake:model`. |
| `FakeModel`, `Turn` | `@lugos/testing` | The returned port and one scripted reply. |
| `fixedClock(start, step?)` | `@lugos/testing` | A `Clock` whose `now()` returns `start`, then advances by `step` milliseconds (default 0) on each call. |
| `sequentialIds(prefix?)` | `@lugos/testing` | An `IdGen` returning `<prefix>1`, `<prefix>2`… (default prefix `id-`). |
| `modelPortContract(makePort)` | `@lugos/testing/contracts` | The `ModelPort` contract as runner-agnostic `{ name, run }` cases. `makePort(scenario)` returns a fresh port answering that scenario. Cases: for each scenario, a completed stream's last part is its only `finish` or `error` part; the tool-call scenario yields a `tool-call` part whose input is a string; with a signal aborted before the model call, iteration rejects with the signal's reason, unwrapped, before any `text-delta` or `tool-call` part; `id` is a non-empty `provider:model` string. |
| `modelPortScenarios`, `ModelPortScenario`, `ContractCase` | `@lugos/testing/contracts` | The fixed scenarios (`text reply`, `tool-call reply`): a `request` without its signal, and a `reply` that passes every case. Record provider cassettes for exactly these requests. |
| `denyNetwork()` | `@lugos/testing/deny-network` | Replaces the global `fetch`, `WebSocket` and `EventSource` with stand-ins that refuse and record each attempt. Returns `{ attempts, restore }`. Instances stack; restore them in reverse order. Nothing is patched on import. |
| `NetworkDenial`, `NetworkAttempt` | `@lugos/testing/deny-network` | The returned handle and one refused attempt (`api`, `target`). |
| `recordReplay({ dir, mode, fetch? })` | `@lugos/testing` | Returns a fetch function backed by the cassettes in `dir`; it never patches the global `fetch`. Like `fetch`, it rejects with the signal's reason when the request's signal is already aborted. `replay` serves the first unused cassette that matches the method, URL and normalized body (JSON keys sorted; a multipart form part by part, whatever its boundary), and rejects when none matches. `record` calls `fetch` (default: the global one) and writes one file per exchange, `<nnn>-<method>-<path>.json`. |
| `Cassette`, `CassetteBody`, `CassetteFormField`, `Fetch`, `RecordReplayOptions` | `@lugos/testing` | The cassette file format, the fetch shape and the options. A request `body` is the text, or for `multipart/form-data` an object `{ multipart: [...] }` listing the parts in order: `{ name, value }` for a text field, `{ name, filename, type, size, sha256 }` for a file. |
| `findKeyLike(text)` | `@lugos/testing` | The key-like strings in `text`: bearer tokens, `sk-` keys, UUID-shaped keys, long hex or base64 strings. |

Recording replaces `Authorization`, `api-key`, token and cookie headers, and every key-like value in URLs, bodies and headers, with `[REDACTED]`. Requests match after the same redaction.

A multipart body is read from its bytes, so the boundary never matters and each file keeps the media type it was sent with on the wire, which is the same on every runtime. Parts compare sorted by name. A file matches on its name, file name, media type, size in bytes and SHA-256 digest; the digest is written in hexadecimal groups of eight, so that the cassette secret scan does not mistake it for a key, and the bytes themselves are never written.

## Non-goals

- `fakeModel` replays turns as given: it neither checks nor repairs them, so it can also play a faulty port.
- The contract checks that a tool-call input is a string; that it is the model's text byte for byte is for the adapter's own mapping tests.
- No telemetry and no network call of its own: only `record` mode reaches a service, through the fetch function you pass or the global one.
- No global `fetch` patching for replay, and no streaming fidelity: recorded bodies are text, replayed in one piece.
- Cassettes do not keep uploaded files: a multipart file is matched by its digest, so the cassette cannot rebuild it.
- `record` mode overwrites files with the same name but does not delete stale cassettes: record into an empty folder.

## Licence

CeCILL-C v1.0 (`CECILL-C`). See the repository's `LICENSE` file.
