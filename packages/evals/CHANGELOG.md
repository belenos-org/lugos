# @lugos/evals

## 0.9.0

### Minor Changes

- 8d9f573: The budget is a mechanism: lugos computes no money (decision G4, ADR 0002 amendment of 2026-11-30). Breaking: `@lugos/core` removes `Budget.maxCost`, `AgentConfig.prices`, the `Money`, `Price` and `PriceTable` types, and `cost` from the `usage` event, `RunResult` and `SerializedRunState`; `@lugos/evals` removes the `costUnder` scorer; `@lugos/ag-ui`'s `CUSTOM lugos.usage` value is `{ usage }` only. `maxSteps`, `maxInputTokens` and `maxOutputTokens` stay. New: `StepContext.usage`, the run's usage so far, so that a `beforeModel` hook applies the caller's own quota or price policy by denying the model call. A reported token count that is not a non-negative integer (negative, fractional, `NaN`, infinite) is no longer trusted: it is charged at its worst case and the usage is marked `estimated`. The provider's documentation no longer calls a model id the key of a price table.
- b8bc402: First `@lugos/evals` API: `defineScorer`, the deterministic scorers `abstainedCorrectly`, `citationsInContext`, `noForbiddenSource`, `schemaValid` and `costUnder`, and `runGoldenSet`, which returns a JSON report with per-scorer means over scored cases and counts of unscored cases. Scorers read a run's events and `RunResult`, read passages through the citation shape `{ abstain, passages }`, unwrap edited tool results, and report a run as not scored, never 0, when a retrieval result was truncated.
- cb42128: Add JSONL datasets, Markdown reports and CI thresholds: `readCases(text)` reads cases from JSONL text, one object per line in file order, and throws `LugosConfigError` naming the bad line; `formatReport(report)` renders a `GoldenSetReport` as deterministic Markdown; `checkThresholds(report, { [scorer]: minimum })` returns pass/fail values with the mean and minimum, where not-scored cases never count as 0 and an unknown scorer throws. New types: `JsonCase`, `ThresholdCheck`.
- c53ea33: `noForbiddenSource` refuses a predicate `forbidden` together with a `cited` accessor with `LugosConfigError`: a predicate judges retrieved passages only, so `cited` was ignored. List the forbidden ids to check citations too.
- lugos 0.9.0, the first published release. Every `@lugos/*` package shares one version. The public API is the one 1.0 will freeze, but 0.9 makes no stability promise yet: until 1.0.0, a breaking change is a minor release and anything else a patch, as [docs/versioning.md](https://github.com/belenos-org/lugos/blob/main/docs/versioning.md) says. Each package has a guide in `docs/guides/`, and `docs/standards.md` lists the standards it follows and their versions. Each archive ships its licence texts and a CycloneDX SBOM.

### Patch Changes

- c53ea33: A scorer that returns something other than `{ score }` or `{ notScored }`, such as a bare number, now rejects with `LugosConfigError` naming the scorer instead of a `TypeError`.
- 2d79fda: Create the `@lugos/tools`, `@lugos/rag`, `@lugos/hitl` and `@lugos/evals` packages. They export nothing yet; their M2 API follows.
- 3cfd00a: Every package declares `"engines": { "node": ">=22" }`, the oldest Node line it is tested on. CI now also runs the test suite on Node 24 and Node 26. Bun is not declared in `engines`, because package managers do not enforce that key; the README states the supported Bun version.
- Updated dependencies [8d9f573]
- Updated dependencies [b83dd44]
- Updated dependencies [f3f1a10]
- Updated dependencies [37cda99]
- Updated dependencies [a9107a9]
- Updated dependencies [9e0efdd]
- Updated dependencies [1f18c71]
- Updated dependencies [89274f4]
- Updated dependencies [64c8437]
- Updated dependencies [c8a4578]
- Updated dependencies [c8a4578]
- Updated dependencies [c8a4578]
- Updated dependencies [3263b66]
- Updated dependencies [b2f37db]
- Updated dependencies [ad1776c]
- Updated dependencies [7b950d3]
- Updated dependencies [307b7dc]
- Updated dependencies [c07e7fc]
- Updated dependencies [2dc061d]
- Updated dependencies [c973b5c]
- Updated dependencies [d57bea3]
- Updated dependencies [538b5cc]
- Updated dependencies
- Updated dependencies [217eaa2]
- Updated dependencies [ca9e814]
- Updated dependencies [bbe3828]
- Updated dependencies [3cfd00a]
  - @lugos/core@0.9.0
