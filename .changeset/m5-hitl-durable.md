---
'@lugos/hitl': minor
---
Durable runs: `createApprovals({ store, clock, runs: { store, ids, leaseMs } })` returns a `DurableDesk` that keeps run state in a `RunStore` under leases, with `durableRun()` for new runs. `resumeOptions` acquires a lease, gives `durable`, recovers stranded runs and answers `unrecorded` or `ended`. `release` frees a lease, and `record` refuses a run without a record. Unknown-outcome requests keep `outcomeUnknown` and refuse an edited `input`. Adds `memoryRunStore()` and the types `DurableDesk`, `DurableReadiness` and `DurableRuns`. `ResumeReadiness` gains the `unrecorded` and `ended` reasons, which consumers must handle.
