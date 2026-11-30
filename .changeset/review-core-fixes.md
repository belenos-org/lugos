---
'@lugos/core': minor
---

Fixes from the review of 2026-11-30. A model reply that is not complete (finish reason `length`, `content-filter`, `error` or `interrupted`, or no `finish` part) is charged, then ends the run with `run.error` code `model_incomplete` instead of `end`; its tool calls do not run. An abort no longer waits for a middleware hook or the output validator. The run loop is iterative and its cost per step no longer grows with the transcript, so long runs neither overflow the stack nor slow down. Breaking out of a run's events before `result` is read aborts the run and closes the model stream. `defineAgent` rejects a `maxSteps` that is not a positive integer and token limits that are not non-negative integers with `LugosConfigError`. API: `Reply` gains `finishReason?`, `RunState` gains `messageBytes`, `createRunHandle` takes an optional `stop`, and `requestBytes` and `jsonByteLength` join `requestByteLength` in the model-call module.
