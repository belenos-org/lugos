# External facts (verified 2026-11-29)

These facts were checked on 2026-11-29 against the npm registry (`https://registry.npmjs.org/<package>/latest`), the GitHub API or the project sources. Re-check versions before pinning: they move weekly.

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
| `@ag-ui/core`, `@ag-ui/encoder` | 1.0.5 | MIT | AG-UI events and SSE encoder |
| `@a2ui/agent` | 0.2.1 | Apache-2.0 | Depends on `@a2ui/web_core` and `antlr4ng`. Agent-side A2UI (catalogue negotiation, compilation) |
| `@a2ui/web_core`, `@a2ui/lit`, `@a2ui/react` | 0.16.x | Apache-2.0 | Renderers (front-end side, not used by lugos) |
| `@modelcontextprotocol/sdk` | 1.32.2 | MIT | Heavy: express, hono, cors, jose |
| `@a2a-js/sdk` | 1.3.0 | Apache-2.0 | `jose`; the rest are optional peers |
| `@opentelemetry/api` | 1.10.0 | Apache-2.0 | No dependencies |
| `elysia` | 1.4.32 (in use by the consumer) | MIT | Direct deps: cookie, exact-mirror, fast-decode-uri-component, memoirist |

## A2UI 1.0

- Released on 2026-11-11 under Apache-2.0 (Google).
- Messages: `createSurface`, `updateComponents`, `updateDataModel`, `deleteSurface`, plus bidirectional function calls.
- The UI is a flat adjacency list of components with exactly one root. Data bindings use paths.
- A catalogue is identified by a `catalogId` URI, with JSON Schema components, functions and instructions. The basic catalogue includes Text, Image, Icon, Video, AudioPlayer, Row, Column, List, Card, Tabs, Divider, Modal, Button, CheckBox, TextField, DateTimeInput, ChoicePicker and Slider.
- There is no official Vue renderer. The consumer will mount the official Lit renderer inside Nuxt.

## Scaleway Generative APIs (provider of the first consumer)

- **API.** OpenAI-compatible, region fr-par. Base URL `https://api.scaleway.ai/v1`, or the project-scoped form `https://api.scaleway.ai/<project-id>/v1` (confirmed by the live session of 2026-11-30, which also confirmed the behaviours listed in ADR 0002, Consequences).
- **Endpoints documented:**
  - chat completions;
  - embeddings;
  - `/v1/audio/transcriptions`, with model `whisper-large-v3`.
  - The **Responses API is stateless and supports `function` tools only**. Target chat completions.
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
- `LICENSE.fr` was downloaded over plain HTTP from `http://www.cecill.info/licences/Licence_CeCILL-C_V1-fr.txt`. The HTTPS certificate chain did not validate on this machine, and the file could not be cross-checked. **Re-verify it** against the official site before the first public release.

## Name availability (`lugos`)

- On 2026-11-29 (rechecked at 15:21): no npm package `lugos`, no `@lugos/core`, no package published under the `@lugos` scope, no PyPI project `lugos`. GitHub has only small unrelated repositories whose names contain the string (for example an OVH VPS monitor bundle).
- npm scope ownership (whether a user or organisation named `lugos` exists) was **not** verified.
- Unrelated homonym: Lugus, a municipality in Sulu (Philippines).

## Unverified (check before relying on it)

- Exact AG-UI 1.0.5 event names (`RUN_STARTED`, `TEXT_MESSAGE_CONTENT`, `TOOL_CALL_START`, …): read them from `@ag-ui/core`.
- Conformance of `@a2ui/agent` 0.2.1 to A2UI 1.0.
- Behaviour of SSE, multipart and `AbortSignal` under Bun 1.4 with Elysia 1.4: prove it with tests.
- Tool-call streaming format of the Scaleway models (deltas of `tool_calls`) and support for `response_format: json_schema` per model.
- Whether the transcription endpoint returns segments or timestamps with `whisper-large-v3`.
