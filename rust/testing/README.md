# lugos-testing

> **Status: pre-alpha. Version 0.1.1 is on crates.io; this repository's code is ahead of it (the images, files and tool content of milestone M21 are not released yet).** The Rust implementation of `@lugos/testing` (milestone M15, waves 1 and 2).

## Purpose

`lugos-testing` makes agents testable offline and deterministically: a scripted model, a fixed clock and sequential ids, a seeded generator, record and replay of HTTP exchanges as JSON cassettes (the reference's cassettes replay unchanged), a transport that refuses the network, canonical JSON (RFC 8785), a deterministic embedder and an in-memory vector port, and the contracts of the model port, the run store, the conversation store, the approval store and the vector port, which an application runs against its own adapters.

## Install

On crates.io: `cargo add --dev lugos-testing`. The lugos crates are versioned together: take the same version of each.

## Example

```rust
use futures::StreamExt;
use futures::executor::block_on;
use lugos_core::{AgentEvent, AgentOptions, Budget, ModelStreamPart, RunOptions, define_agent};
use lugos_testing::{fake_model, fixed_clock, sequential_ids};
use std::sync::Arc;

// One scripted turn per model call, in the reference's JSON form.
let turn: Vec<ModelStreamPart> = serde_json::from_value(serde_json::json!([
    { "type": "text-delta", "delta": "Hello" },
    { "type": "finish", "finishReason": { "unified": "stop" },
      "usage": { "inputTokens": 3, "outputTokens": 1 } },
]))?;
let mut options = AgentOptions::<()>::default();
options.name = "greeter".to_owned();
options.clock = Some(Arc::new(fixed_clock(1_000, 1)));
options.ids = Some(Arc::new(sequential_ids("run-")));
let agent = define_agent(Arc::new(fake_model(vec![turn])), Budget::new(1), options)?;

let events: Vec<AgentEvent> = block_on(agent.run("Hi", RunOptions::default())?.collect());
assert!(matches!(&events[0], AgentEvent::RunStarted { run_id, .. } if run_id == "run-1"));
# Ok::<(), Box<dyn std::error::Error>>(())
```

## API surface

The whole surface, one line per item, is [`rust/api/testing.txt`](../api/testing.txt). In short:

| Item | What it is |
|---|---|
| `fake_model(turns)`, `FakeModel`, `Turn` | A model that streams one scripted turn per model call and keeps the requests |
| `fixed_clock(start, step)`, `sequential_ids(prefix)`, `seeded_random(seed)` | Deterministic time, ids and draws (the reference's generator, draw for draw) |
| `record_replay(options)`, `RecordReplay`, `Mode`, `Cassette`, `find_key_like` | Record and replay HTTP exchanges as cassettes, without secrets: a `lugos_core::HttpTransport`, which record mode sends through `options.transport` |
| `deny_network()`, `NetworkDenial` | A `lugos_core::HttpTransport` that refuses every request and records the attempt |
| `Fetch`, `HttpRequest`, `HttpResponse` | Deprecated: the first transport shape of these helpers, kept for existing callers; use `lugos_core::HttpTransport` |
| `model_port_contract`, `run_store_contract`, `conversation_store_contract`, `approval_store_contract`, `ContractCase` | The port contracts, one case per rule, to run against an adapter |
| `hash_embedder(dimensions)`, `memory_vector_port()`, `vector_port_contract` | A deterministic embedder (lexical, not semantic), an in-memory vector port, and the vector-port contract |
| `ListableVectorPortShape`, `DocumentListQueryShape`, `DocumentPageShape`, `ListedDocumentShape`, `listable_vector_port_contract` | A vector port that lists its documents (the same trait as `lugos-rag`'s `ListableVectorPort`, with the same JSON forms), which `MemoryVectorPort` implements in ascending order of document id, and its contract |
| `run_store_lifecycle_contract`, `approval_store_lifecycle_contract`, `conversation_store_lifecycle_contract`, `opaque_field_contract(OpaqueStores)` | The lifecycle contracts of managed stores (`ManagedRunStoreShape`, `ManagedApprovalStoreShape`, `ManagedConversationStoreShape`), and the opaque-field contract: a store whose state and ask slots are `serde_json::Value` (`ManagedRunStoreShape<Value>`, `ManagedApprovalStoreShape<Value, Value>`, over `RunRecordOf`, `ApprovalRecordOf` and their kin) keeps any JSON there |
| `canonical(value)` | Canonical JSON (RFC 8785), the form the cross-language fixtures are compared in |

## Non-goals

- No async runtime and no HTTP client: a transport is the caller's, and the tests run with `futures::executor::block_on`. `record_replay` and `deny_network` are passed as they are to `http_provider`, `connect_mcp` or `connect_a2a`; their `sleep` returns at once, since they hold no timer.
- No network: a test that needs an endpoint replays a cassette.
- `hash_embedder` captures no meaning: two texts are close when they share words. It makes tests deterministic; it is not a model.

## Licence

CeCILL-C (`LICENSE`, `LICENSE.fr`).
