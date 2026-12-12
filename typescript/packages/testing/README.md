# @lugos/testing

> **Status: pre-alpha. Version 0.9.0 is on npm; this repository's code is ahead of it.** Milestones M1 to M5; M3 adds the `ApprovalStore` contract case for `effect` and `requestReason`; M5 adds `runStoreContract`, the `ConversationStore` case for a repeated `runId` and the `ApprovalStore` case for `outcomeUnknown`; M12 adds `promptSourceContract` and `memoryPromptSource`; M14 adds the lifecycle contracts of managed stores, `opaqueFieldContract` and the managed `memoryConversationStore({ clock })`; M20 adds an exchange whose input is a list of content parts to the `ConversationStore` contract; M24 adds `recordStorageContract` and `recordStorageRace`, the `RunStore` case for `parties` and the `ApprovalStore` case for `approver` and `authorization`.

**Guide:** [Testing an agent](https://github.com/belenos-org/lugos/blob/main/docs/guides/testing.md), a task-oriented walk-through with a complete program.

**Usage tests:** [`test/usage/`](https://github.com/belenos-org/lugos/tree/main/typescript/packages/testing/test/usage), one complete, offline program per task (script a model, forbid the network, replay cassettes, check an adapter with a contract suite), which you can copy.

## Purpose

Deterministic test helpers for lugos and for code built on it. This release provides a scripted model, a fixed clock and sequential ids, a seeded random generator, a token-hashing embedder and an in-memory vector store and prompt source, network denial for test suites, record/replay of HTTP exchanges as JSON cassettes, and contract suites that any `ModelPort`, `VectorPort`, `ApprovalStore`, `ConversationStore` or `RunStore` adapter, or prompt source, can run, so that tests run offline, deterministically, and never stub `fetch` by hand.

## Install

Version 0.9.0 is on npm:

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

A deterministic embedder and an in-memory vector store, then the `VectorPort` contract:

```ts runnable
import { hashEmbedder, memoryVectorPort, seededRandom } from '@lugos/testing'
import { vectorPortContract } from '@lugos/testing/contracts'

const embedder = hashEmbedder({ dimensions: 64 })
const signal = new AbortController().signal
const texts = ['Published: how to brew tea', 'Draft: tea tasting notes']
const { embeddings } = await embedder.embed({ values: texts, signal })

const port = memoryVectorPort()
await port.replaceDocument({
  documentId: 'tea',
  fingerprint: 'v1',
  chunks: texts.map((content, index) => ({
    id: `tea#${index}`,
    documentId: 'tea',
    content,
    metadata: { status: index === 0 ? 'published' : 'draft' },
    vector: embeddings[index] ?? [],
  })),
})
const [query = []] = (await embedder.embed({ values: ['brew tea'], signal })).embeddings
const hits = await port.query({ vector: query, topK: 5, filter: [{ status: 'published' }] })
console.log(hits.map((hit) => hit.id)) // [ 'tea#0' ]: the draft never matches the filter

const random = seededRandom(42)
console.log(random.pick(['a', 'b', 'c']) === seededRandom(42).pick(['a', 'b', 'c'])) // true

for (const { name, run } of vectorPortContract(memoryVectorPort)) {
  await run()
  console.log('passed:', name)
}
```

An in-memory conversation store, then the `ConversationStore` contract:

```ts runnable
import { memoryConversationStore } from '@lugos/testing'
import { conversationStoreContract } from '@lugos/testing/contracts'

const conversations = memoryConversationStore()
await conversations.append('ana/thread-1', { runId: 'run-1', input: 'Hi', output: 'Hello.' })
await conversations.append('ana/thread-1', { runId: 'run-2', input: 'Score?', output: { score: 3 } })
await conversations.append('ana/thread-1', { runId: 'run-2', input: 'Score?', output: 'retry' }) // stores nothing
console.log(await conversations.load('ana/thread-1', { last: 1 })) // [ { runId: 'run-2', … } ]
console.log(await conversations.load('bob/thread-1', { last: 10 })) // []

for (const { name, run } of conversationStoreContract(memoryConversationStore)) {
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
| `fakeModel(script, { id? })` | `@lugos/testing` | A `ModelPort` that answers model call *n* with turn *n* of `script` (a `Turn` is an array of stream parts), unvalidated. A model call past the script throws. Once the request's signal is aborted, iteration rejects with `signal.reason`, unwrapped, and yields nothing more. `requests` lists every received request, in order. A turn may hold `provider-data` parts, such as a thinking block before a tool call; the next request's history then holds them first in that assistant message, as the core keeps them. `id` defaults to `fake:model`. |
| `FakeModel`, `Turn` | `@lugos/testing` | The returned port and one scripted reply. |
| `fixedClock(start, step?)` | `@lugos/testing` | A `Clock` whose `now()` returns `start`, then advances by `step` milliseconds (default 0) on each call. |
| `sequentialIds(prefix?)` | `@lugos/testing` | An `IdGen` returning `<prefix>1`, `<prefix>2`… (default prefix `id-`). |
| `modelPortContract(makePort)` | `@lugos/testing/contracts` | The `ModelPort` contract as runner-agnostic `{ name, run }` cases. `makePort(scenario)` returns a fresh port answering that scenario. Cases: for each scenario, a completed stream's last part is its only `finish` or `error` part; the tool-call scenario yields a `tool-call` part whose input is a string; with a signal aborted before the model call, iteration rejects with the signal's reason, unwrapped, before any `text-delta` or `tool-call` part (a `provider-data` part may come first); `id` is a non-empty `provider:model` string. |
| `vectorPortContract(makePort)` | `@lugos/testing/contracts` | The `VectorPort` contract as runner-agnostic cases. `makePort()` returns a fresh, empty port of 3-dimensional vectors. Cases: a query returns only hits whose metadata satisfies every clause; conflicting clauses on one key return nothing; a missing key never matches, not even `null`, and values compare strictly; `replaceDocument` replaces the old chunks with the new ones together, even for a query issued while it runs; `fingerprint` is the last one stored and `undefined` once deleted; `deleteDocument` removes the document's chunks and only those; `query` filters first, returns at most `topK` hits, by similarity descending, equal similarities by id. |
| `listableVectorPortContract(makePort)` | `@lugos/testing/contracts` | The contract of a vector port that lists its documents (`ListableVectorPortShape`, the same as `ListableVectorPort` in `@lugos/rag`), as runner-agnostic cases. `makePort()` returns a fresh, empty port of 3-dimensional vectors. Each case stores seven documents, one of them twice, and pages through them with `limit` 2, deleting after the first page the last document listed (which the cursor may name) and one not listed yet. Cases: a page holds at most `limit` documents and only the last page has no cursor; no document is listed twice; every document present for the whole paging is listed, and the one deleted before its page is not; each document is listed with the fingerprint it was last stored with. |
| `approvalStoreContract(makeStore)` | `@lugos/testing/contracts` | The `ApprovalStore` contract as runner-agnostic cases. `makeStore()` returns a fresh, empty store. Cases: `put` of an existing `requestId` returns `conflict` with the stored record and never overwrites it; a record keeps its `effect` and `requestReason` through `answer` and every read, apart from the answer's `reason`; a record keeps its `elicitation`, and an answer its `content` and `action`, through `answer` and every read; a record keeps its `outcomeUnknown` (the idempotency key of a tool call whose retry it decides) through `answer` and every read; `answer` with the current version applies the update and increments the version, with a stale version returns `conflict` and changes nothing (compare-and-set), and for an unknown id returns `missing`; `saveRun` keeps the latest state, unclaimed, with a new version; `claimRun` claims the current version once, and returns `conflict` for a second claim or a stale version; `pendingFor` lists pending records by `createdAt`, for one assignee or all, whatever their `expiresAt` (expiry is computed by the caller, not the store); `forRun` lists the run's records. |
| `conversationStoreContract(makeStore)` | `@lugos/testing/contracts` | The `ConversationStore` contract as runner-agnostic cases. `makeStore()` returns a fresh, empty store. Cases: `load` returns the exchanges whole (a JSON `output` and an input of content parts included), in append order; it returns the last `last` exchanges (a positive integer), still in append order; ids are isolated, each returning only the exchanges appended to it; an unknown id returns `[]`; `append` of an exchange whose `runId` the conversation already holds stores nothing and keeps the first (so a commit retried after a crash stores one exchange). |
| `runStoreLifecycleContract(makeStore)`, `approvalStoreLifecycleContract(makeStore)`, `conversationStoreLifecycleContract(makeStore)` | `@lugos/testing/contracts` | The lifecycle cases of a managed store (ADR 0017, sections 3 to 5), one shared set over each kind. `makeStore(clock)` returns a fresh, empty managed store whose `updatedAt` reads `clock`; each case moves it. Cases: `delete` gives `ok`, then `missing`, and no method reads or lists the deleted unit (a run deleted under a live lease: its holder's `write` gives `lost`, `acquire` gives `missing`; an append after a conversation's deletion starts anew); `prune` deletes the units last written before `before`, returns their ids, respects `limit` and deletes nothing the second time (runs: only the statuses in `status`, default `ended`, never `running`; approvals: only units with a stored run and no pending request still answerable at `before`); `list` pages by `(updatedAt, id)` with an opaque cursor, summaries holding only `id`, `updatedAt`, `labels` and a run's `status`, exact filters, every unit once during a concurrent write; invalid limits, cursors and times reject and change nothing; tenants `A`, `B` and none are isolated in every method, and the empty tenant rejects. A unit is a run record, a run id (its stored run and approval records) or a conversation. |
| `opaqueFieldContract({ runs?, approvals? })` | `@lugos/testing/contracts` | Cases for stores whose state and ask slots are `JsonValue`: an object and a string in the state, and a JSON array in the elicitation, read back deep-equal after a JSON round trip through `create`, `write`, `load`, `saveRun`, `loadRun`, `claimRun`, `put`, `get` and `answer`. An adapter that maps a state to typed columns fails them, and cannot hold sealed records. |
| `ManagedRunStoreShape`, `ManagedApprovalStoreShape`, `ManagedConversationStoreShape`, `LifecycleShape`, `ScopeShape`, `ListQueryShape`, `PruneQueryShape`, `SummaryShape` | `@lugos/testing/contracts` (the conversation ones also `@lugos/testing`) | The structural types of managed stores, assignable to and from `@lugos/governance`'s. |
| `runStoreContract(makeStore)` | `@lugos/testing/contracts` | The `RunStore` contract as runner-agnostic cases. `makeStore()` returns a fresh, empty store. Every loaded record must equal itself after a JSON round trip; journal order is free. Cases: `create` stores a record that `load` returns whole, and an existing `runId` gives `conflict` without overwriting; `acquire` with the current version and a free or expired lease (`expiresAt ≤ now`) increments the version, sets the lease and the status `running`, and an unknown run gives `missing`; a live lease or a stale version gives `conflict` with the stored record (compare-and-set); `write` under the lease applies the update, renews the lease or releases it (`expiresAt: null`) and never changes the version; after a takeover a write with the old owner or version gives `lost` (fencing); an `ended` record never changes (`write` gives `lost`, even under its lease, and `acquire` `conflict`); a journal entry replaces the one with the same key or is added, whole with its `attempt` and outcome; two `write`s of distinct entries run with `Promise.all` both persist, so a store that reads, modifies and writes a whole record must not lose one. The memory implementation, `memoryRunStore()`, ships with `@lugos/hitl`. |
| `recordStorageContract(make)` | `@lugos/testing/contracts` | The rules of a `RecordStorage` ([`@lugos/stores`](https://github.com/belenos-org/lugos/blob/main/typescript/packages/stores/README.md)) as runner-agnostic cases, in one process. `make()` returns a fresh, empty storage. Cases: reads and changes by revision, eight changes at once, marks left by deletions, keys compared byte for byte, partitions, filters, order, pages and `purgeMarks`. |
| `recordStorageRace(seed)`, `RecordStorageRace` | `@lugos/testing/contracts` | The races of a `RecordStorage` that several processes share. Start `workers` processes; each opens its own storage and calls `work(storage, worker, log)`, where `log` appends a line to one file that all share. Then `check(storage, lines)` rejects with the broken rule when no order of the operations explains every answer. One race sees most faults, not all: run many seeds. |
| `RecordStorageShape`, `RecordKeyShape`, `RecordIndexShape`, `StoredRecordShape`, `ChangeOutcomeShape`, `RecordQueryShape`, `RecordPageOptionsShape`, `RecordPageShape` | `@lugos/testing/contracts` | The port's types, declared structurally, so that this package still depends on the core only: the same types as in `@lugos/stores`, which a type test there checks. |
| `runHandleContract(wrap)`, `AgentWrapper` | `@lugos/testing/contracts` | The run-handle contract of an agent wrapper as runner-agnostic cases (ADR 0028). `wrap(agent)` returns the wrapper under test around an agent of the contract's own on a scripted model. Cases: reading only `result` runs the run and gives the inner run's result; iterating yields the inner run's events unchanged, then `result` gives its result; a second iteration, or one after `result` was read, throws `LugosError` `run_consumed`; `result` read while iterating resolves once the iteration ends, every event going to the iterator; breaking out before `result` is read aborts the model call and the run ends `aborted`, after `result` was read the run ends normally; the caller's `signal` reaches the model call; run options (a per-run `model`) reach the inner run. `tracedAgent`, `auditedAgent` and `scoredAgent` pass it. |
| `promptSourceContract(make)` | `@lugos/testing/contracts` | The prompt source contract as runner-agnostic cases, typed structurally as `@lugos/models`'s `PromptSource` (`PromptSourceShape`), so that this package still depends on the core only. `make(prompts)` returns a fresh source holding exactly the fixture entries. Cases: a name and a version give that entry, its text unmodified (spaces, braces and non-ASCII text kept), and no `label`; a name and a label give the version the label points to, with `label` set; a bare name gives a concrete version, whose fetch gives the same text; an unknown name, version or label rejects with a `LugosError` coded `prompt_not_found`, never another version; a reference with both `version` and `label` rejects with a `LugosError` coded `config_invalid`; two fetches of one version are deep-equal plain JSON data; a fetch with an aborted `signal` rejects with `signal.reason`, unwrapped. |
| `memoryPromptSource(prompts)` | `@lugos/testing` | A prompt source in memory over `PromptEntry` items `{ name, version, text, labels? }`. A bare name resolves to the last entry listed for it, a label to the last entry listing it; the prompt carries `label` only when fetched by label. It passes `promptSourceContract`. |
| `PromptEntry`, `PromptSourceShape` | `@lugos/testing`, `@lugos/testing/contracts` | One fixture entry, and the prompt source shape: the same as `PromptSource` in `@lugos/models`, which a type test keeps mutually assignable. |
| `modelPortScenarios`, `ModelPortScenario`, `ContractCase` | `@lugos/testing/contracts` | The fixed scenarios (`text reply`, `tool-call reply`): a `request` without its signal, and a `reply` that passes every case. The `tool-call reply` starts with a `provider-data` part, as a model that thinks before its tool call answers. Record provider cassettes for exactly these requests. |
| `denyNetwork()` | `@lugos/testing/deny-network` | Replaces the global `fetch`, `WebSocket` and `EventSource` with stand-ins that refuse and record each attempt. Returns `{ attempts, restore }`. Instances stack; restore them in reverse order. Nothing is patched on import. |
| `NetworkDenial`, `NetworkAttempt` | `@lugos/testing/deny-network` | The returned handle and one refused attempt (`api`, `target`). |
| `recordReplay({ dir, mode, fetch?, redactHeaders? })` | `@lugos/testing` | Returns a fetch function backed by the cassettes in `dir`; it never patches the global `fetch`. Like `fetch`, it rejects with the signal's reason when the request's signal is already aborted. `replay` serves the first unused cassette that matches the method, URL and normalized body (JSON keys sorted; a multipart form part by part, whatever its boundary), and rejects when none matches. `record` calls `fetch` (default: the global one) and writes one file per exchange, `<nnn>-<method>-<path>.json`. |
| `Cassette`, `CassetteBody`, `CassetteFormField`, `Fetch`, `RecordReplayOptions` | `@lugos/testing` | The cassette file format, the fetch shape and the options. A request `body` is the text, or for `multipart/form-data` an object `{ multipart: [...] }` listing the parts in order: `{ name, value }` for a text field, `{ name, filename, type, size, sha256 }` for a file. |
| `seededRandom(seed)` | `@lugos/testing` | A deterministic pseudo-random generator (mulberry32): `next()` in [0, 1), `int(min, max)` inclusive, `pick(items)` (throws on an empty array). The same seed gives the same sequence. Type `SeededRandom`. |
| `hashEmbedder({ dimensions, id? })` | `@lugos/testing` | An `EmbeddingPort` that hashes each lower-cased letter-and-digit token into one of `dimensions` buckets, with a sign from the hash, and L2-normalises the vector; a text without tokens gives a zero vector. It honours a request's `dimensions`, reports the token count as `usage.inputTokens`, and throws `LugosConfigError` unless `dimensions` is a positive integer. `id` defaults to `hash:<dimensions>`. |
| `memoryVectorPort()` | `@lugos/testing` | A `VectorPort` in memory, which also lists its documents (`ListableVectorPortShape`): `matchesFilter` from `@lugos/core` for filters, cosine similarity (0 against a zero vector), equal similarities ordered by id. A query vector of another size rejects. `listDocuments({ limit, cursor? })` answers `{ items: { documentId, fingerprint }[], cursor? }` in ascending order of document id by Unicode code point, the cursor being the last id listed and absent on the last page; a `limit` that is not an integer from 1 to 1,000 rejects with `LugosConfigError` (`config_invalid`). It passes `listableVectorPortContract`. |
| `ListableVectorPortShape` | `@lugos/testing`, `@lugos/testing/contracts` | A `VectorPort` with `listDocuments`, declared structurally so that this package depends on the core only; `ListableVectorPort` of `@lugos/rag` is the same type. |
| `memoryConversationStore()`, `memoryConversationStore({ clock })` | `@lugos/testing` | A `ConversationStore` in memory: one list of exchanges per conversation id, in append order. `load` returns the last `last` of them (a positive integer, as the core passes it), and `[]` for an unknown id. `append` stores nothing when the conversation already holds an exchange with the same `runId`. With a `clock` (required for it), a managed store: every method takes an optional last scope whose tenant is a partition of its own (the empty tenant rejects with `LugosConfigError`), `delete`, `prune` and `list` act on whole conversations, a conversation's labels are the scope's at its first append, and its `updatedAt` is the clock's time at its last append. Invalid queries reject with `LugosConfigError`. |
| `findKeyLike(text)` | `@lugos/testing` | The key-like strings in `text`: bearer tokens, `sk-` keys, UUID-shaped keys, long hex or base64 strings. |

Recording replaces `Authorization`, `api-key`, `x-api-key`, token and cookie headers, the headers named in `redactHeaders` (case-insensitive), and every key-like value in URLs, bodies and headers, with `[REDACTED]`, in recorded requests and responses alike. Requests match after the same redaction.

A multipart body is read from its bytes, so the boundary never matters and each file keeps the media type it was sent with on the wire, which is the same on every runtime. Parts compare sorted by name. A file matches on its name, file name, media type, size in bytes and SHA-256 digest; the digest is written in hexadecimal groups of eight, so that the cassette secret scan does not mistake it for a key, and the bytes themselves are never written.

## Non-goals

- `hashEmbedder` captures shared words, not meaning: it is for deterministic tests, not for retrieval quality.
- `memoryVectorPort` scans every record on each query, and `memoryConversationStore` keeps every exchange until it is dropped; both are test doubles, not storage engines: a durable conversation store is the application's. The reference in-memory approval and run stores ship with `@lugos/hitl`; a durable run store is the application's.
- `memoryPromptSource` stores no history, moves no label and renders nothing into a prompt: a prompt registry is the application's.
- `fakeModel` replays turns as given: it neither checks nor repairs them, so it can also play a faulty port.
- The contract checks that a tool-call input is a string; that it is the model's text byte for byte is for the adapter's own mapping tests.
- No telemetry and no network call of its own: only `record` mode reaches a service, through the fetch function you pass or the global one.
- No global `fetch` patching for replay, and no streaming fidelity: recorded bodies are text, replayed in one piece.
- Cassettes do not keep uploaded files: a multipart file is matched by its digest, so the cassette cannot rebuild it.
- `record` mode overwrites files with the same name but does not delete stale cassettes: record into an empty folder.

## Licence

CeCILL-C v1.0 (`CECILL-C`). See the repository's `LICENSE` file.
