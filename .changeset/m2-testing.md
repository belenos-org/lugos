---
'@lugos/testing': minor
---

Add `seededRandom(seed)`, a deterministic `hashEmbedder({ dimensions, id? })` and `memoryVectorPort()`, which filters with the core's `matchesFilter` and orders by cosine similarity then id. `@lugos/testing/contracts` adds `vectorPortContract` and `approvalStoreContract`, runner-agnostic cases for `VectorPort` and `ApprovalStore` adapters. `recordReplay` gains a `redactHeaders` option and now redacts those headers, with `authorization`, `api-key` and `x-api-key`, in recorded requests and responses.
