---
'@lugos/evals': minor
---

First `@lugos/evals` API: `defineScorer`, the deterministic scorers `abstainedCorrectly`, `citationsInContext`, `noForbiddenSource`, `schemaValid` and `costUnder`, and `runGoldenSet`, which returns a JSON report with per-scorer means over scored cases and counts of unscored cases. Scorers read a run's events and `RunResult`, read passages through the citation shape `{ abstain, passages }`, unwrap edited tool results, and report a run as not scored, never 0, when a retrieval result was truncated.
