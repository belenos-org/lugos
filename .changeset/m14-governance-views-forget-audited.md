---
"@lugos/governance": minor
---

Add scoped views, erasure by subject and audited stores (M14, ADR 0017, sections 3, 4 and 6):

- `scoped(store, scope)` returns a view of a managed store bound to one scope (`RunStoreView`, `ApprovalStoreView`, `ConversationStoreView`, with `ScopedLifecycle`), to build per request and pass wherever a store goes.
- `forget(stores, { labels, scope })` deletes every record of a subject, runs first, then approvals, then conversations, and returns the ids per kind (`ForgetStores`, `Forgotten`); empty labels reject.
- `audited(store, options)` gives a `store.deleted` entry per `delete` and a `store.pruned` entry per `prune`, with the tenant of the call's scope (none for an unscoped call), fail-closed with `audit_failed`.
- `AuditOptions.clock` is now required: the package reads no time of its own.
