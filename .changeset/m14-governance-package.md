---
"@lugos/governance": minor
---

Create the `@lugos/governance` package (M14, ADR 0017, sections 1, 2, 6 and 7). It depends on `@lugos/core`, and on `@lugos/hitl` for types only, and joins the fixed version group. This first version holds types only:

- Managed stores: `ManagedRunStore`, `ManagedApprovalStore` and `ManagedConversationStore`, the core store ports with an optional last `scope` on every method, a `kind`, and the `Lifecycle` methods `delete`, `prune` and `list`; `Scope`, `RecordLabels`, `ListQuery`, `ListPage`, `StoreSummary` and `PruneQuery`; the record shapes with a state or elicitation slot of another type (`RunRecordOf`, `RunWriteOf`, `StoredRunOf`, `RunClaimOf`, `ApprovalRecordOf`, `ApprovalWriteOf`). With their default type arguments the managed stores are assignable to the core ports.
- Audit: `AuditEntry`, `AuditSink` and `AuditOptions`.
- Keys: `KeyRing` and `Envelope`.
