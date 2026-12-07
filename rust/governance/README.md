# lugos-governance

> **Status: pre-alpha, not published.** The Rust implementation of `@lugos/governance` (milestone M18, wave 3), without the encrypted wrapper yet.

## Purpose

`lugos-governance` gives lugos stores and runs what an operator needs to keep tenants apart, answer for decisions and erase a subject. `scoped` binds a managed store to one tenant and its labels, and the view goes wherever a core store goes. `audited_agent`, `audited_desk` and `audited` give an `AuditEntry` to your sink for each run started and ended, hook decision, approval raised, requested, answered and applied, claim, refused resume, release, deletion and prune. The sink is awaited before the event is yielded or the result returned: when it fails, the operation fails with `audit_failed` (fail-closed). `forget` deletes every record of a subject, runs first.

Entries hold ids, names, outcomes and codes, never a message, tool input or output; with `AuditContent::Entry` they add the free-text reasons only. lugos makes no network call: the sink, the clock and the stores are yours.

## Install

Not published yet, and the crate names are working names (TBD). Once published: `cargo add lugos-governance`. Until then, depend on it by path from this repository.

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
| `audited_agent(agent, AuditOptions)` | An `AuditedAgent`; its `run` and `resume` give an `AuditedRunHandle`, a stream of the run's events with `result()`. A resume's `run.started` and `approval.applied` are written before its first pull |
| `audited_desk(desk, AuditOptions)` | An `AuditedDesk` over an `ApprovalDesk`, with its methods; a refused `run.claimed` releases the claim |
| `forget(&ForgetStores, &labels, &scope)` | Deletes every record with `labels` under `scope`, runs, then approvals, then conversations, and returns the ids per kind (`Forgotten`). Empty labels fail with `config_invalid` |
| `AuditOptions::new(sink, clock)` | The `AuditSink` and the clock, then optional fields: `actor`, `tenant` and `content` (`AuditContent::None` by default) |
| `AuditEntry` | One entry: `kind` (serialized `type`), `at` and the optional fields of its type, serialized in the reference's field order |
| `AuditFailed` | The error of a refused entry, coded `audit_failed`, holding the sink's error |
| `ManagedConversationStoreShape`, `ManagedKind` | The managed conversation store trait, and the kind (`run`, `approval`, `conversation`) each managed store trait names in its entries |

## Non-goals

- No sink, log store or retention period of its own: the caller writes entries where it wants and decides what is old.
- No content in entries by default, and no policy: who may delete or forget is the caller's rule.
- No encryption yet: the encrypted wrapper and its key ring come with a later task.
- No network call and no telemetry.

## Licence

CeCILL-C, as the rest of lugos: [`LICENSE`](LICENSE) (English) and [`LICENSE.fr`](LICENSE.fr) (French).
