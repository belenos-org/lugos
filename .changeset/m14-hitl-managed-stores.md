---
"@lugos/hitl": minor
---

Add managed memory stores (M14, ADR 0017, section 5). `memoryRunStore({ clock })` and `memoryApprovalStore({ clock })` return stores with an optional trailing scope `{ tenant?, labels? }` on every method and the lifecycle methods `delete`, `prune` and `list`; the approval store's unit is a run id. `memoryApprovalStore.fromJSON(json, { clock })` restores a managed store, whose JSON keeps each unit's tenant, labels and last write. Called without options, both functions return the plain stores, and the plain JSON form is unchanged. New types: `ManagedMemoryApprovalStore`, `ManagedRunStoreShape`, `ManagedApprovalStoreShape`, `LifecycleShape`, `ScopeShape`, `LabelsShape`, `ListQueryShape`, `PruneQueryShape`, `SummaryShape`, `RunRecordOf`, `StoredRunOf`, `ApprovalRecordOf`.
