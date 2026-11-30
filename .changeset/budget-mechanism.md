---
'@lugos/core': minor
'@lugos/evals': minor
'@lugos/ag-ui': minor
'@lugos/provider-openai-compatible': patch
---

The budget is a mechanism: lugos computes no money (decision G4, ADR 0002 amendment of 2026-11-30). Breaking: `@lugos/core` removes `Budget.maxCost`, `AgentConfig.prices`, the `Money`, `Price` and `PriceTable` types, and `cost` from the `usage` event, `RunResult` and `SerializedRunState`; `@lugos/evals` removes the `costUnder` scorer; `@lugos/ag-ui`'s `CUSTOM lugos.usage` value is `{ usage }` only. `maxSteps`, `maxInputTokens` and `maxOutputTokens` stay. New: `StepContext.usage`, the run's usage so far, so that a `beforeModel` hook applies the caller's own quota or price policy by denying the model call. A reported token count that is not a non-negative integer (negative, fractional, `NaN`, infinite) is no longer trusted: it is charged at its worst case and the usage is marked `estimated`. The provider's documentation no longer calls a model id the key of a price table.
