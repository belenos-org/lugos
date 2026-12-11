# lugos-governance

> **Status: pre-alpha. Version 0.1.1 is on crates.io; this repository's code is ahead of it (the images, files and tool content of milestone M21 are not released yet).** The Rust implementation of `@lugos/governance` (milestone M18, wave 3).

## Purpose

`lugos-governance` gives lugos stores and runs what an operator needs to keep tenants apart, answer for decisions and erase a subject. `scoped` binds a managed store to one tenant and its labels, and the view goes wherever a core store goes. `audited_agent`, `audited_desk` and `audited` give an `AuditEntry` to your sink for each run started and ended, hook decision, approval raised, requested, answered and applied, claim, refused resume, release, deletion and prune. The sink is awaited before the event is yielded or the result returned: when it fails, the operation fails with `audit_failed` (fail-closed). `forget` deletes every record of a subject, runs first. `encrypted` keeps a store's content sealed with your keys.

Entries hold ids, names, outcomes and codes, never a message, tool input or output; with `AuditContent::Entry` they add the free-text reasons only. lugos makes no network call: the sink, the clock and the stores are yours.

`encrypted` wraps a managed store whose slots hold JSON (`Arc<dyn ManagedRunStoreShape<Value>>`, `Arc<dyn ManagedApprovalStoreShape<Value, Value>>`, or a conversation store) and gives a managed store of the core's types: each content field (a run's state, journal outcomes and end, an `Attached` outcome's value and parts included, a request's input, reasons, edited input, question and answer, an exchange's input, a text or parts, and output) is sealed with AES-256-GCM under your key ring's current key and stored as an envelope `{"v":1,"kid":…,"iv":…,"ct":…}`; ids, times, statuses and labels stay clear, so the store still filters and orders. Each envelope is bound to its key id, store kind, tenant, record and field: moved elsewhere or tampered with, it fails with `store_decrypt_failed`, and a key id your ring does not hold gives `store_key_unavailable`. Your `KeyRing` gives raw 32-byte keys and is read at every operation, so rotating needs no migration. The IVs come from the operating system through `getrandom`; no function takes one. Envelopes are the same in every language: a store sealed by the reference opens here, and the other way round.

## Install

On crates.io: `cargo add lugos-governance`. The lugos crates are versioned together: take the same version of each.

## Example

```rust
use futures::FutureExt;
use futures::executor::block_on;
use lugos_core::{Clock, RunStore};
use lugos_governance::{AuditOptions, audited, scoped};
use lugos_hitl::{LifecycleShape, ManagedRunStoreShape, ScopeShape, managed_memory_run_store};
use std::sync::{Arc, Mutex};

struct Now;
impl Clock for Now {
    fn now(&self) -> u64 {
        1_000
    }
}

let lines = Arc::new(Mutex::new(Vec::new()));
let held = Arc::clone(&lines);
let sink = move |entry| {
    held.lock().unwrap().push(serde_json::to_string(&entry).unwrap());
    futures::future::ready(Ok(())).boxed()
};
let store: Arc<dyn ManagedRunStoreShape> = Arc::new(managed_memory_run_store(Arc::new(Now)));
let runs = Arc::new(audited(store, AuditOptions::new(sink, Arc::new(Now))));
let acme = scoped(runs.clone() as Arc<dyn ManagedRunStoreShape>, ScopeShape::tenant("acme"));
assert!(block_on(acme.load("run-1")).unwrap().is_none());
block_on(runs.delete("run-1", &ScopeShape::tenant("acme"))).unwrap();
assert_eq!(
    lines.lock().unwrap()[0],
    r#"{"at":1000,"tenant":"acme","type":"store.deleted","store":"run","id":"run-1","outcome":"missing"}"#,
);
```

## API surface

The whole surface, one line per item, is [`rust/api/governance.txt`](../api/governance.txt). The entry types and their fields are the reference's: see [`@lugos/governance`](../../typescript/packages/governance/README.md).

| Item | What it is |
|---|---|
| `scoped(store, ScopeShape)` | A view (`RunStoreView`, `ApprovalStoreView`, `ConversationStoreView`) of an `Arc<dyn ManagedRunStoreShape>`, `Arc<dyn ManagedApprovalStoreShape>` or `Arc<dyn ManagedConversationStoreShape>`: the core store port and `ScopedLifecycle` (`delete`, `prune`, `list`), with no scope argument. A view cannot be scoped or audited again |
| `audited(store, AuditOptions)` | An `Audited` managed store of the same kind: `delete` gives `store.deleted`, `prune` gives `store.pruned`, the other methods pass through |
| `audited_agent(agent, AuditOptions)` | An `AuditedAgent`; its `run` (which takes `impl Into<RunInput>`, as core's does) and `resume` give an `AuditedRunHandle`, a stream of the run's events with `result()`. A resume's `run.started` and `approval.applied` are written before its first pull |
| `audited_desk(desk, AuditOptions)` | An `AuditedDesk` over an `ApprovalDesk`, with its methods; a refused `run.claimed` releases the claim |
| `forget(&ForgetStores, &labels, &scope)` | Deletes every record with `labels` under `scope`, runs, then approvals, then conversations, and returns the ids per kind (`Forgotten`). Empty labels fail with `config_invalid` |
| `AuditOptions::new(sink, clock)` | The `AuditSink` and the clock, then optional fields: `actor`, `tenant` and `content` (`AuditContent::None` by default) |
| `AuditEntry` | One entry: `kind` (serialized `type`), `at` and the optional fields of its type, serialized in the reference's field order |
| `AuditFailed` | The error of a refused entry, coded `audit_failed`, holding the sink's error |
| `encrypted(store, EncryptOptions)` | An `Encrypted` managed store of the same kind whose content slots are sealed in `store`; `EncryptOptions::new(keys)` takes an `Arc<dyn KeyRing>` |
| `KeyRing`, `CurrentKey` | Your keys: `current(scope)` gives the id and 32 bytes of the key that seals, `by_id(id, scope)` the key that opens, or `None` |
| `Envelope` | A sealed value's JSON form, with its `kid`, `iv` and `ct`; serde reads and writes it |
| `CipherError` | A value that did not open: `DecryptFailed` (`store_decrypt_failed`) or `KeyUnavailable` (`store_key_unavailable`), never holding the plaintext |
| `ManagedConversationStoreShape`, `ManagedKind` | The managed conversation store trait, and the kind (`run`, `approval`, `conversation`) each managed store trait names in its entries |

## Non-goals

- No sink, log store or retention period of its own: the caller writes entries where it wants and decides what is old.
- No content in entries by default, and no policy: who may delete or forget is the caller's rule.
- No key generation, storage or caching, no key derivation and no `zeroize`: keys are yours, read at every operation. Protection is AES-256-GCM's as `aes-gcm` gives it, no more.
- `wasm32-unknown-unknown` has no operating-system random source: building there needs a `getrandom` backend that your application chooses (ADR 0021, section 8).
- No network call and no telemetry.

## Licence

CeCILL-C, as the rest of lugos: [`LICENSE`](LICENSE) (English) and [`LICENSE.fr`](LICENSE.fr) (French).
