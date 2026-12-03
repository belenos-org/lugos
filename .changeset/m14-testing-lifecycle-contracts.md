---
"@lugos/testing": minor
---

Add the lifecycle contracts of managed stores (M14, ADR 0017, sections 3 to 5). `runStoreLifecycleContract`, `approvalStoreLifecycleContract` and `conversationStoreLifecycleContract` take a factory `(clock) => store` and return cases for deletion, pruning, listing and tenant isolation, where every method alone must reject the empty tenant; `opaqueFieldContract({ runs?, approvals? })` checks that a store's `JsonValue` state and ask slots keep any JSON. `memoryConversationStore({ clock })` returns a managed conversation store (scope, `delete`, `prune`, `list`); called without options it returns the plain store, unchanged. New types: `ManagedRunStoreShape`, `ManagedApprovalStoreShape`, `ManagedConversationStoreShape`, `LifecycleShape`, `ScopeShape`, `ListQueryShape`, `PruneQueryShape`, `SummaryShape`. The existing contracts do not change.
