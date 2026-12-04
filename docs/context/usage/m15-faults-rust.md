# M15 — the Rust fault catalogues (FR-LANG39)

Each catalogue `scripts/faults/rust/<name>.json` translates the reference catalogue `scripts/faults/<name>.json` (M10): every reference fault that the reference tests catch has a planted Rust fault that names it, or a reason why Rust has no counterpart. `scripts/ci-local.sh faults rust <name>` plants each fault alone in the crate source, runs `cargo test -p lugos-<name>` on the MSRV toolchain, and restores the source. This report is written by `bun scripts/faults-rust.ts --summary` from the JSON reports next to it.

| Crate | Planted | Caught | Survived | Build errors | Reference faults with a reason |
|---|---|---|---|---|---|
| `lugos-core` | 105 | 105 | 0 | 0 | 12 |
| `lugos-testing` | 40 | 40 | 0 | 0 | 24 |
| `lugos-provider-http` | 71 | 71 | 0 | 0 | 4 |
| `lugos-tools` | 35 | 35 | 0 | 0 | 8 |

## `lugos-core`

Every planted fault is caught (105).

| Reference fault | Why it has no Rust counterpart |
|---|---|
| `token-limit-non-integer-accepted` | Budget::max_input_tokens and Budget::max_output_tokens are Option<u64>: a negative or non-integer token limit cannot be built, so no runtime check exists to break. |
| `negative-usage-trusted` | ReportedUsage counts are Option<u64>: a negative or non-integer count is not representable (its JSON is refused when read, D-2), so the non-negative check has no runtime code in Rust. |
| `provider-data-not-checked` | ProviderData::data is a serde_json::Value, which holds only JSON, so the not-JSON check has no Rust code; the parity map lists the reference test as ts-only for this reason. |
| `hook-context-missing` | StepContext::context is an Arc<C> the shell can only clone from RunOptions::context: generic code has no other C to put there, so the type system keeps hooks from losing the caller context. |
| `second-iteration-allowed` | Divergence D-5: RunHandle::result takes the handle by value, so a second consumer does not compile and run_consumed has no runtime code in Rust. |
| `is-tool-error-accepts-plain-object` | A tool error is the ToolOutput::Error variant of an enum, not a branded object: a plain JSON { code, message } is ToolOutput::Value by its type, so no isToolError test exists to break. |
| `is-tool-elicitation-accepts-plain-object` | A returned ask is the ToolOutput::Elicitation variant of an enum, not a branded object: a plain JSON value is ToolOutput::Value by its type, so no isToolElicitation test exists to break. |
| `filter-matches-inherited-key` | A serde_json::Map has no prototype: every key of the metadata is its own, so the own-key check has no Rust code to break. |
| `request-bytes-counts-signal` | Divergence D-3: a Rust ModelRequest carries no abort signal, so request_byte_length has no signal to leave out. |
| `nan-max-steps-accepted` | Budget::max_steps is a u64: NaN and Infinity are not representable, so the integer check has no Rust code (the zero check is max-steps-zero-accepted). |
| `undefined-result-not-null` | A tool returns ToolOutput::Value(serde_json::Value), which cannot be undefined: the undefined-to-null mapping has no Rust code. |
| `ch-tool-context-dropped` | ToolContext::context is an Arc<C> the shell can only clone from RunOptions::context: generic code has no other C to put there, so the type system keeps tools from losing the caller context. |

## `lugos-testing`

Every planted fault is caught (40).

| Reference fault | Why it has no Rust counterpart |
|---|---|
| `fakemodel-ignores-an-aborted-signal` | Divergence D-3: a Rust model request carries no abort signal; a model call is aborted by dropping its stream, so there is no signal reason to reject with and no code that checks it. |
| `fakemodel-wraps-the-abort-reason` | Divergence D-3: a Rust model request carries no abort signal; a model call is aborted by dropping its stream, so there is no signal reason to reject with and no code that checks it. |
| `denynetwork-websocket-unrecorded` | ts-only gap of conformance/parity/rust.md (forbid-network-access-in-tests row): Rust has no ambient network global (fetch, EventSource, WebSocket) to patch or restore; deny_network() returns a NetworkDenial transport the caller passes, and it has no restore(). |
| `denynetwork-restore-not-idempotent` | ts-only gap of conformance/parity/rust.md (forbid-network-access-in-tests row): Rust has no ambient network global (fetch, EventSource, WebSocket) to patch or restore; deny_network() returns a NetworkDenial transport the caller passes, and it has no restore(). |
| `denynetwork-restore-drops-fetch` | ts-only gap of conformance/parity/rust.md (forbid-network-access-in-tests row): Rust has no ambient network global (fetch, EventSource, WebSocket) to patch or restore; deny_network() returns a NetworkDenial transport the caller passes, and it has no restore(). |
| `hashembedder-case-sensitive` | Wave 2, T21: hashEmbedder and memoryVectorPort (vectors.ts) are not implemented in lugos-testing yet (conformance/parity/rust.md: search-documents-without-an-embedding-model is wave 2). |
| `hashembedder-not-normalised` | Wave 2, T21: hashEmbedder and memoryVectorPort (vectors.ts) are not implemented in lugos-testing yet (conformance/parity/rust.md: search-documents-without-an-embedding-model is wave 2). |
| `hashembedder-ignores-request-dimensions` | Wave 2, T21: hashEmbedder and memoryVectorPort (vectors.ts) are not implemented in lugos-testing yet (conformance/parity/rust.md: search-documents-without-an-embedding-model is wave 2). |
| `hashembedder-accepts-zero-dimensions` | Wave 2, T21: hashEmbedder and memoryVectorPort (vectors.ts) are not implemented in lugos-testing yet (conformance/parity/rust.md: search-documents-without-an-embedding-model is wave 2). |
| `memoryvector-applies-only-the-first-clause` | Wave 2, T21: hashEmbedder and memoryVectorPort (vectors.ts) are not implemented in lugos-testing yet (conformance/parity/rust.md: search-documents-without-an-embedding-model is wave 2). |
| `memoryvector-returns-one-hit-for-topk-zero` | Wave 2, T21: hashEmbedder and memoryVectorPort (vectors.ts) are not implemented in lugos-testing yet (conformance/parity/rust.md: search-documents-without-an-embedding-model is wave 2). |
| `memoryvector-sorts-ascending` | Wave 2, T21: hashEmbedder and memoryVectorPort (vectors.ts) are not implemented in lugos-testing yet (conformance/parity/rust.md: search-documents-without-an-embedding-model is wave 2). |
| `memoryvector-replace-appends` | Wave 2, T21: hashEmbedder and memoryVectorPort (vectors.ts) are not implemented in lugos-testing yet (conformance/parity/rust.md: search-documents-without-an-embedding-model is wave 2). |
| `memoryvector-delete-keeps-fingerprint` | Wave 2, T21: hashEmbedder and memoryVectorPort (vectors.ts) are not implemented in lugos-testing yet (conformance/parity/rust.md: search-documents-without-an-embedding-model is wave 2). |
| `memoryconversation-loads-the-first-exchanges` | Wave 2, T21: memoryConversationStore (conversations.ts) is not implemented in lugos-testing yet (conformance/parity/rust.md: keep-conversations-per-tenant-in-memory is wave 2; the Rust contract tests use a support MapConversationStore). |
| `memoryconversation-shares-ids` | Wave 2, T21: memoryConversationStore (conversations.ts) is not implemented in lugos-testing yet (conformance/parity/rust.md: keep-conversations-per-tenant-in-memory is wave 2; the Rust contract tests use a support MapConversationStore). |
| `memoryconversation-duplicate-checks-only-the-last` | Wave 2, T21: memoryConversationStore (conversations.ts) is not implemented in lugos-testing yet (conformance/parity/rust.md: keep-conversations-per-tenant-in-memory is wave 2; the Rust contract tests use a support MapConversationStore). |
| `modelcontract-accepts-an-object-input` | Enforced by the Rust type system: lugos_core::ToolCall.input is a String, so a port cannot yield a parsed object (ts-only gap of conformance/parity/rust.md, check-a-model-port-with-the-contract row). |
| `modelcontract-accepts-a-wrapped-abort` | Divergence D-3: the Rust model port contract has no abort case, since a model request carries no abort signal and a model call is aborted by dropping its stream. |
| `vectorcontract-accepts-a-partial-replace` | Wave 2, T21: vectorPortContract is not implemented in lugos-testing yet (conformance/parity/rust.md: check-a-vector-port-with-the-contract is wave 2). |
| `vectorcontract-ignores-topk` | Wave 2, T21: vectorPortContract is not implemented in lugos-testing yet (conformance/parity/rust.md: check-a-vector-port-with-the-contract is wave 2). |
| `approvalcontract-accepts-unordered-pending` | Wave 2, T21: approvalStoreContract is not implemented in lugos-testing yet (conformance/parity/rust.md: check-an-approval-store-with-the-contract is wave 2). |
| `approvalcontract-accepts-a-second-claim` | Wave 2, T21: approvalStoreContract is not implemented in lugos-testing yet (conformance/parity/rust.md: check-an-approval-store-with-the-contract is wave 2). |
| `ch-denynetwork-restore-keeps-an-added-global` | ts-only gap of conformance/parity/rust.md (forbid-network-access-in-tests row): Rust has no ambient network global (fetch, EventSource, WebSocket) to patch or restore; deny_network() returns a NetworkDenial transport the caller passes, and it has no restore(). |

## `lugos-provider-http`

Every planted fault is caught (71).

| Reference fault | Why it has no Rust counterpart |
|---|---|
| `fetch-read-at-construction` | Enforced by the Rust type system: HttpProviderConfig::transport is a required Arc<dyn HttpTransport> the caller passes in, so there is no ambient globalThis.fetch to read at construction or at each request. |
| `abort-while-credentials-pending-becomes-error` | Divergence D-3: Rust resolvers (Resolvable) get no abort signal and a model call is aborted by dropping its stream, so there is no signal reason to reject with and no code path that could turn an abort into a credentials_unavailable error part. |
| `abort-mid-stream-keeps-yielding` | Divergence D-3: a Rust model call is aborted by dropping its stream, which ends it at once; there is no abort signal checked between parts, so no code path can keep yielding after an abort. |
| `ch-abortable-sleep-ignores-abort` | No Rust counterpart: lugos-provider-http ships no default sleep (HttpTransport::sleep is the caller's, a required trait method), and by divergence D-3 a model call waiting before a retry is aborted by dropping its future, so there is no abort listener to break. |

## `lugos-tools`

Every planted fault is caught (35).

| Reference fault | Why it has no Rust counterpart |
|---|---|
| `schema-without-json-schema-throws-plain-error` | ts-only gap of conformance/parity/rust.md (bring-your-own-json-schema FR-TL5): a Rust ToolInputSchema always holds its JSON Schema (its schema field is a JsonSchema), so a check without a JSON Schema does not compile and define_tool has no such error path. |
| `schema-converter-failure-throws-plain-error` | ts-only gap of conformance/parity/rust.md (fix-a-refused-tool-definition, the date case): the Rust tool takes the caller's JSON Schema as JSON and converts no schema library's types, so there is no converter whose failure define_tool reports. |
| `input-schema-uses-output-form` | ts-only gap of conformance/parity/rust.md (fix-a-refused-tool-definition): Rust converts no schema library's schema, so there is no input or output form to choose; ToolSpec.input_schema is the caller's JsonSchema unchanged. |
| `input-schema-wrong-draft` | ts-only gap of conformance/parity/rust.md (fix-a-refused-tool-definition): Rust converts no schema library's schema, so it targets no JSON Schema draft; the caller's JsonSchema, $schema included, is sent unchanged. |
| `max-result-bytes-fraction-accepted` | Enforced by the Rust type system: max_result_bytes is an Option<usize>, so a non-integer value does not compile and no runtime check exists to break. |
| `ch-timeout-applies-only-with-injected-signal` | Divergence D-7: lugos-tools has no timer, so a timeout_ms without timeout_signal is a config_invalid error and the reference's default AbortSignal.timeout path does not exist in Rust. |
| `ch-system-timeout-in-seconds` | Divergence D-7: lugos-tools has no default timer (the reference's AbortSignal.timeout), so there is no system timeout whose unit could be wrong. |
| `ch-input-schema-not-plain-json` | ts-only gap of conformance/parity/rust.md (fix-a-refused-tool-definition, JSON Schema form not a JSON object): a Rust JsonSchema is a serde_json JSON object by its type, so it is plain JSON and no runtime conversion exists to break. |
