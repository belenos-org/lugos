---
'@lugos/testing': minor
---
Add `runStoreContract`, the contract suite for `RunStore` adapters: create and conflict, acquire by compare-and-set with leases, fenced writes, ended records that never change, journal entries replaced by key, and two concurrent writes that must both persist. **Breaking:** `conversationStoreContract` gains a case. An `append` of an exchange whose `runId` the conversation already holds must store nothing, so third-party conversation stores must deduplicate by `runId` before upgrading. `memoryConversationStore` now does.
