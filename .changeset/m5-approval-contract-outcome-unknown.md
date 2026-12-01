---
'@lugos/testing': minor
---
`approvalStoreContract` gains a case: a record keeps its `outcomeUnknown` (the idempotency key of a tool call whose retry it decides) through `put`, `answer`, `get`, `pendingFor` and `forRun`. **Breaking for third-party approval stores**, which must store and return the field before upgrading.
