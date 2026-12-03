---
"@lugos/context": minor
---

Compaction (M13, ADR 0016, section 7).

- `compaction({ trigger, summarize, keepSteps, chunkSteps, memo, namespace?, onUsage? })` is a middleware whose `prepareModel` hook, once the caller's `trigger` holds, replaces the head of the planned messages with the caller's summary in a user message: the request sent is `[system, summary, …tail]`. The head is cut by whole chunks of `chunkSteps` steps before the last `keepSteps`, never between a tool call and its results; provider data is removed from the tail. Summaries are memoised in the caller's `memo` by the SHA-256 of the namespace and the head. `summarize(head, ctx)` receives the hook context of the step (run id, context, signal); the memo key holds neither, so a tenant-specific summarizer needs one memo or `namespace` per tenant. The summarizer's usage goes to `onUsage`, never to the run's budget. Invalid options throw `LugosConfigError`.
- `CompactionOptions` and `CompactionMemo` type its options and the memo.
