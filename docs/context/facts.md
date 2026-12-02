# External facts (verified 2026-11-29, M3 facts 2026-11-30)

These facts were checked on 2026-11-29 against the npm registry (`https://registry.npmjs.org/<package>/latest`), the GitHub API or the project sources. The AG-UI, A2UI, Elysia and Nuxt facts were checked again on 2026-11-30 by the M3 research, with probes in the pinned Bun 1.4.5 and Node 22 images ([ADR 0006](../decisions/0006-protocols-and-elysia.md)). Re-check versions before pinning: they move weekly.

## Dependencies considered

| Package | Version seen | Licence | Notes |
|---|---|---|---|
| `@ai-sdk/provider` | — | Apache-2.0 | Language-model specification (types). Usable for the shape of `ModelPort` |
| `@ai-sdk/openai-compatible` | 3.0.96 | Apache-2.0 | Depends on `@ai-sdk/provider` and `@ai-sdk/provider-utils`. **Not** on the gateway. Chat, completion, embedding and image only: **no transcription** |
| `@ai-sdk/provider-utils` | — | Apache-2.0 | Depends on `@workflow/serde` (Apache-2.0) and `eventsource-parser` |
| `ai` | 7.0.184 | Apache-2.0 | **Do not use.** It always depends on `@ai-sdk/gateway`, which pulls `@vercel/oidc`, `@vercel/cli-config` and `@vercel/cli-exec` (with `execa`). The gateway is called only when a model is passed as a string |
| `eventsource-parser` | — | MIT | No dependencies |
| `@standard-schema/spec` | — | MIT | Types only |
| `zod` | 4.x | MIT | Optional peer |
| `@ag-ui/core` | 1.0.5 (2026-11-17) | MIT | AG-UI event types, `EventType` (a runtime enum), `PROTOCOL_VERSION`. **No dependencies**; `zod` is an optional peer, and the main entry does not load it (`@ag-ui/core/schemas` does) |
| `@ag-ui/encoder` | 1.0.5 | MIT | SSE framing is one line (`data: <JSON>\n\n`), but it depends on `@ag-ui/proto`, hence `zod`, `@bufbuild/protobuf` (2.9 MB, `Apache-2.0 AND BSD-3-Clause`) and `@protobuf-ts/protoc` (a `protoc` downloader, no install script). Not used by lugos (ADR 0006) |
| `@ag-ui/client` | 1.0.5 | MIT | `HttpAgent` takes a `fetch` option, validates events with `zod`, verifies the sequence, tracks pending interrupts and builds resume entries (`buildResumeArray`). Depends on `@ag-ui/encoder`, `@ag-ui/proto`, `rxjs` 7.8.1 (Apache-2.0), `uuid`, `fast-json-patch`, `compare-versions`, `untruncate-json` (MIT). `zod` 4.6.7 satisfies its peer. Test oracle only |
| `@a2ui/agent` | 0.2.1 | Apache-2.0 | Depends on `@a2ui/web_core` 0.16.1 (with `lit`, `zod` 3, `antlr4ng`), about 41 MB, all licences allowed. `validatePayload` is **correct on every probed A2UI v1.0 case**, but **importing it defines globals** (`customElements`, `lit*`) and it throws instead of returning values. Test oracle only (ADR 0006) |
| `@ag-ui/a2ui-middleware` | 0.0.16 | MIT | Carrier convention, not normative: a tool result `{ a2ui_operations }` becomes `ACTIVITY_SNAPSHOT { messageId: 'a2ui-surface-<toolCallId>', activityType: 'a2ui-surface', content: { a2ui_operations }, replace: true }`; user actions come back in `forwardedProps.a2uiAction.userAction`. Not a dependency |
| `@a2ui/web_core`, `@a2ui/lit`, `@a2ui/react` | 0.16.x | Apache-2.0 | Renderers (front-end side, not used by lugos) |
| `@modelcontextprotocol/sdk` | 1.32.2 | MIT | Heavy: express, hono, cors, jose |
| `@a2a-js/sdk` | 1.3.0 | Apache-2.0 | `jose`; the rest are optional peers |
| `@opentelemetry/api` | 1.10.0 | Apache-2.0 | No dependencies |
| `elysia` | 1.4.32 (2026-11-11, in use by the consumer) | MIT | Direct deps: cookie, exact-mirror, fast-decode-uri-component, memoirist. Peers: `@sinclair/typebox`, `exact-mirror`, `file-type`, `openapi-types`, `@types/bun`, `typescript` (all allowed). `2.0.0-rc.6` was published on 2026-11-25 |
| `nuxt` | 4.7.0 | MIT | An install brings 410 packages with **14 licence violations** (`lightningcss` MPL-2.0, `caniuse-lite` CC-BY-4.0, BlueOak-1.0.0 for `glob`, `minimatch`, `lru-cache` and `tar`, CC0 for `@speed-highlight/core`) and **`@vercel/nft`** (deny-listed). It cannot be in lugos's tree |

## AG-UI 1.0

- Protocol version `"1.0"`, a frozen specification; packages 1.0.5.
- **Events:** `RUN_STARTED { threadId, runId, protocolVersion?, parentRunId?, input? }`, `RUN_FINISHED { threadId, runId, result?, outcome?, usage? }`, `RUN_ERROR { message, code?, usage? }`, `STEP_STARTED`/`STEP_FINISHED { stepName }`, `TEXT_MESSAGE_START { messageId, role? }`/`CONTENT { messageId, delta }`/`END`, `TOOL_CALL_START { toolCallId, toolCallName, parentMessageId? }`/`ARGS { toolCallId, delta }`/`END`, `TOOL_CALL_RESULT { messageId, toolCallId, content, role? }`, `STATE_SNAPSHOT`/`DELTA`, `MESSAGES_SNAPSHOT`, `ACTIVITY_SNAPSHOT { messageId, activityType, content, replace? }`/`DELTA`, `CUSTOM { name, value }`, `RAW`. Base fields: `timestamp`, `rawEvent`, `metadata` (the key `ag-ui` is reserved).
- **Outcomes:** `{ type: 'success', pendingToolCallIds? }`, `{ type: 'interrupt', interrupts }`, `{ type: 'cancelled' }`. `TokenUsage` has optional `inputTokens`, `outputTokens`, `totalTokens`, `provider`, `model` and cache counts; an unknown count must not be sent as 0.
- **Interrupts are official in 1.0:** `Interrupt { id, reason, message?, toolCallId?, responseSchema?, expiresAt? (ISO 8601 by convention), metadata? }`. An interrupted run is closed; **resuming is a new run with a new `runId`** whose `RunAgentInput.resume` (`{ interruptId, status: 'resolved' | 'cancelled', payload? }`) covers every interrupt. A producer must not act on a missing entry and may re-emit the interrupt outcome.
- **Lifecycle:** a run stopped by a limit or on purpose must end `cancelled`; messages, tool calls and steps are closed before `RUN_FINISHED`; nothing follows `RUN_ERROR`.
- **HTTP and SSE:** POST of a JSON `RunAgentInput { threadId, runId (chosen by the client), state?, messages, tools, context, forwardedProps?, resume? }`, `Accept: text/event-stream`, one JSON per `data:` line; keep-alive comments allowed. A refusal before the run is an HTTP error status with no stream; after it, `RUN_ERROR`.
- **In process:** `HttpAgent` with `fetch: (url, init) => app.handle(new Request(url, init))` runs a whole run, interrupt and resume included, on Bun 1.4.5 and Node 22 with the global `fetch` denied (0 attempts). A client abort fires `request.signal` there but does not cancel the body stream.
- **The official client refuses to send** a resume that does not cover every pending interrupt, one naming an unknown interrupt id while interrupts are pending, and one answering an interrupt whose `expiresAt` has passed. It compares `expiresAt` with the real `Date.now()`, so tests that let it drive an interrupt need a server clock in the future.

## A2UI v1.0

- **Repository:** `github.com/a2ui-project/a2ui`, Apache-2.0. **v1.0 is current since 2026-11-06** (stable; formerly 0.10); v0.8 is deprecated.
- **Agent-to-renderer messages:** `createSurface` (which may carry `components` and a `dataModel` inline; `theme` is forbidden), `updateComponents`, `updateDataModel`, `deleteSurface`, plus `callRendererFunction` and `agentFunctionResponse`. Each message requires `version: "1.0"` exactly, and `additionalProperties` is false.
- **Catalogue:** a JSON Schema document `{ catalogId, protocolVersion, components, functions, $defs }`, with `anyComponent` and `anyFunction` in `$defs`. **`catalogId` is an arbitrary string, not necessarily a URI.** Components are flat, each with a `component` constant; external `$ref`s point only to the common types (`common_types.json` defines 21 `$defs`; the basic catalogue references 11 of them); a `DataBinding` is exactly `{ "@path": <JSON Pointer string> }` (`additionalProperties: false`), and `AccessibilityAttributes` has `label`, `description` (both `DynamicString`), `live` (`off`, `polite`, `assertive`) and `hidden` (`DynamicBoolean`); children use `ComponentId` or `ChildList`; `allowedParents` and `allowedChildren` restrict nesting; `Surface` is reserved. A catalogue is never fetched over the network.
- **Basic catalogue:** `catalogs/basic/v1/catalog.json`, 18 components (Text, Image, Icon, Video, AudioPlayer, Row, Column, List, Card, Tabs, Divider, Modal, Button, CheckBox, TextField, DateTimeInput, ChoicePicker, Slider) and 14 functions.
- **Integrity rules beyond JSON Schema:** exactly one root with id `root`; unique ids; ids are UAX #31 identifiers (`^[\p{XID_Start}_][\p{XID_Continue}]*$` with the `u` flag works on Bun and Node); references resolve; every component is reachable from the root; no cycle; `UNALLOWED_PARENT` and `UNALLOWED_CHILD`. Errors are `{ code: VALIDATION_FAILED | UNALLOWED_PARENT | UNALLOWED_CHILD, surfaceId, path, message }`. A generic JSON Schema validator (ajv) alone accepts a missing root, a dangling reference, a duplicate or hyphenated id and an excluded parent.
- There is no official Vue renderer. The consumer will mount the official Lit renderer inside Nuxt.

## Elysia 1.4.32 behaviour (probed)

- Over a real socket, a client abort fires `request.signal` for an `sse()` generator and for a raw `Response(ReadableStream)`.
- A stream silent for 12 s is not cut.
- The probe type-checks under lugos's tsconfig with `skipLibCheck: true`.

## Scaleway Generative APIs (provider of the first consumer)

- **API.** OpenAI-compatible, region fr-par. Base URL `https://api.scaleway.ai/v1`, or the project-scoped form `https://api.scaleway.ai/<project-id>/v1` (confirmed by the live session of 2026-11-30, which also confirmed the behaviours listed in ADR 0002, Consequences).
- **Endpoints documented:**
  - chat completions;
  - embeddings;
  - `/v1/audio/transcriptions`, with model `whisper-large-v3`.
  - The **Responses API is stateless and supports `function` tools only**. Target chat completions.
- **Output-token field and tool choice** (live session of 2026-12-02, `lugos-1n9`, model `mistral-small-3.2-24b-instruct-2506`, recorded in `packages/provider-openai-compatible/test/cassettes/live-m4/`): `max_tokens` and `max_completion_tokens` are both honoured, the same way: a limit of 16 gives 16 output tokens and finish reason `length` (the limit counts output tokens only). `tool_choice: "required"` was enforced in 3 of 3 runs of a prompt asking for no tool call, and a named `tool_choice` too.
- **Models and prices** (catalogue API, assumed excluding VAT, € per million tokens, input/output):

  | Model | Price (in/out) |
  |---|---|
  | `mistral-small-3.2-24b-instruct-2506` | 0.15/0.35 |
  | `mistral-medium-3.5` | 1.5/7.5 |
  | `qwen3-embedding-8b` | 0.10 |
  | `bge-multilingual-gemma2` | 0.10 |
  | `whisper-large-v3` | 0.003 €/min |

  The free tier is 1 M tokens plus 60 minutes of audio per month.
- **Data.** No prompt storage and no training on customer data (per the FAQ).
- **Sources:** `https://github.com/scaleway/docs-content`, in particular:
  - `pages/generative-apis/reference-content/openai-compatibility.mdx`;
  - `pages/generative-apis/how-to/query-audio-models.mdx`;
  - `pages/generative-apis/reference-content/supported-models.mdx`.
- The public Scaleway pricing page sits behind a JavaScript challenge, so prices come from the catalogue API.

## Licence texts

- `LICENSE` is identical to the SPDX `CECILL-C` reference text: whitespace-normalised comparison of the cecill.info and SPDX copies gives a ratio of 1.0. Its sha256 is `6d042f4f5610b9d37acceea18ff84877f5d47f8641acc59395dbba548dd4a7e7`.
- `LICENSE.fr` was first downloaded over plain HTTP from `http://www.cecill.info/licences/Licence_CeCILL-C_V1-fr.txt`. Re-verified on 2026-11-30: `LICENSE.fr` is byte-identical (sha256 `e328dda9ae6787f22364662c28574af0599056a1381b5c798c274b63a4e455f4`) to cecill.info's `Licence_CeCILL-C_V1-fr.txt` fetched over HTTPS (certificate chain not validated on this machine) and over HTTP. `LICENSE` is likewise byte-identical to cecill.info's `Licence_CeCILL-C_V1-en.txt` fetched the same way (sha256 above). Both texts are "Version 1.0 du 2006-09-05".
- CeCILL-C is free according to the FSF but **GPL-incompatible**: the FSF licence list (fetched 2026-11-30) says "it does not contain the explicit GPL-compatibility clause of the basic CeCILL. Please do not release software under this license." The SPDX licence list (release 2026-11-25) gives `CECILL-C` `isOsiApproved: false`, `isFsfLibre: true`.
- The copyleft is scoped to the source code, not to files: an *Integrated Contribution* (Art. 1) covers "any or all modifications, corrections, translations, adaptations and/or new functions integrated into the Source Code", so new files added into lugos stay under CeCILL-C (Art. 5.3.2).

## Name availability (`lugos`)

- On 2026-11-29 (rechecked at 15:21): no npm package `lugos`, no `@lugos/core`, no package published under the `@lugos` scope, no PyPI project `lugos`. GitHub has only small unrelated repositories whose names contain the string (for example an OVH VPS monitor bundle).
- npm scope ownership (whether a user or organisation named `lugos` exists) was **not** verified.
- Unrelated homonym: Lugus, a municipality in Sulu (Philippines).

## Unverified (check before relying on it)

- Multipart under Elysia 1.4 (SSE and `AbortSignal` were probed on 2026-11-30, see *Elysia 1.4.32 behaviour*).
- Conformance of `@a2ui/agent` 0.2.1 beyond the probed cases, and its behaviour in later 0.x releases.
- Whether Elysia 2.0, once released, keeps the abort and streaming behaviour above.
- Tool-call streaming format of the Scaleway models (deltas of `tool_calls`) and support for `response_format: json_schema` per model.
- Whether the transcription endpoint returns segments or timestamps with `whisper-large-v3`.
