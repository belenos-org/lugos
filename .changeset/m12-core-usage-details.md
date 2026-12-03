---
"@lugos/core": minor
---

Usage details (M12, ADR 0015, section 3).

- `Usage` gains three optional detail counts, each a subset of a total: `cachedInputTokens` and `cacheWriteInputTokens` (input tokens read from and written to the provider's prompt cache) and `reasoningTokens` (output tokens spent on reasoning). An adapter sets one only when its wire reports it: absent means unknown, 0 means zero.
- `ReportedUsage` is now `Partial<Omit<Usage, 'estimated'>>`, so a `finish` part may carry the details. The loop copies a detail that is a non-negative integer and drops any other; a detail is never estimated and never sets `estimated`. Budgets still read only the totals.
- `addUsage(a, b)` is exported: it sums the totals and each detail that either side has, the missing side counting 0. A detail summed over model calls of which only some report it is a lower bound.

Run states serialized before this change resume unchanged: the fields are optional.
