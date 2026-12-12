# lugos-hitl

> **Status: pre-alpha. Version 0.1.1 is on crates.io; this repository's code is ahead of it (the images, files and tool content of milestone M21 are not released yet).** The Rust implementation of `@lugos/hitl` (milestone M15, wave 2).

## Purpose

`lugos-hitl` puts a human in the loop of a lugos run. Its desk records the approval requests of an interrupted run, takes each human answer once, lists a reviewer's queue, and gives the options to resume the run once every request is answered, to one caller only. With a run store, the desk also keeps durable runs under leases, so that another process takes over a run whose process died. `ask_tool` lets the model ask the user a question through a form, as MCP's elicitation does, and `run_status` reads a run record as an MCP task status or an A2A task state.

## Install

On crates.io: `cargo add lugos-hitl`. The lugos crates are versioned together: take the same version of each.

## Example

```rust
use futures::executor::block_on;
use lugos_hitl::{
    AnswerInput, AnswerOutcome, DeskOptions, check_elicitation, create_approvals,
    memory_approval_store,
};
use lugos_testing::fixed_clock;
use serde_json::json;
use std::sync::Arc;

// The store and the clock are the application's; the memory store stands for a database.
let store = Arc::new(memory_approval_store());
let desk = create_approvals(DeskOptions::new(store, Arc::new(fixed_clock(1_000, 0))))?;

// `desk.record(&events, &options)` stores the requests of a run's interrupt events; an answer
// to a request that was never recorded is `Missing`, and nothing waits in the queue.
let answer: AnswerInput = serde_json::from_value(json!({ "actor": "ana", "answer": "approved" }))?;
assert_eq!(block_on(desk.answer("unknown", answer))?, AnswerOutcome::Missing);
assert!(block_on(desk.queue("ana"))?.is_empty());

// The answer to a question must fit its form.
let form = json!({ "type": "object", "properties": { "edition": { "type": "integer" } } });
let issues = check_elicitation(form.as_object().ok_or("an object")?, &json!({ "edition": "two" }));
assert_eq!(issues.len(), 1);
# Ok::<(), Box<dyn std::error::Error + Send + Sync>>(())
```

## API surface

- `create_approvals(DeskOptions)` returns an `ApprovalDesk`: `record`, `get`, `answer`, `resume_options`, `release`, `run_agent`, `queue`, and `durable_run` for a desk created with `runs` (`DurableRuns`: a `RunStore`, the lease owners' ids and the lease length).
- A request about a tool call shows the input the call runs with, as a human edited it if one did, and its retry after a crash or a form runs with it. **Finish the upgrade before a person approves such a retry**: a process on an earlier version, given a state saved by this one, shows the edited input and still runs the original.
- `RecordOptions`, `AnswerInput`, `AnswerOutcome` and `ResumeReadiness`: what the desk takes and gives.
- `memory_approval_store()` and `memory_run_store()`: the reference in-memory stores; `MemoryApprovalStore::to_json` and `from_json` give its JSON form.
- `managed_memory_run_store(clock)` and `managed_memory_approval_store(clock)`: managed stores (`ManagedRunStoreShape`, `ManagedApprovalStoreShape`, `LifecycleShape`: `delete`, `prune`, `list`, a `ScopeShape` per method). The shapes are generic over their state and ask slots (`StateSlot`, `AskSlot`), with `SerializedRunState` and `Elicitation` as defaults; with `serde_json::Value` slots (`MemoryRunStore::<Value>::managed`, `MemoryApprovalStore::<Value, Value>::managed`) a store takes `RunRecordOf`, `RunWriteOf`, `ApprovalRecordOf` and their kin and keeps any JSON there, such as sealed envelopes.
- `ask_tool(AskToolOptions)`, `parse_elicitation` and `check_elicitation`: questions through forms.
- `run_status`, `mcp_task_status` and `a2a_task_state`: a run record as a task.

## Non-goals

- No storage engine: durable approval and run stores are the application's adapters, checked by the run-store contract of `lugos-testing`.
- No policy: who may answer, for how long, and who resumes a run are the application's decisions.
- No server, no timer and no network call: every time comes from the desk's clock.

## Licence

CeCILL-C (`LICENSE`, `LICENSE.fr`).
