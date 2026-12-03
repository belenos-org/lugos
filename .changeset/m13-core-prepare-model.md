---
"@lugos/core": minor
---

The request hook (M13, ADR 0016, sections 2 to 4).

- `Middleware` gains `prepareModel(ctx, request)`, a hook that rewrites the `messages` and `tools` of the next model request (`PreparedRequest`) and makes no decision. `ctx` is a `PrepareContext`: a `StepContext` for the step about to start, plus the run's `signal`. The hooks form a pipeline in declaration order, after `beforeModel` and before the model call and its `step.started` event.
- The core checks the prepared request: its system messages, with their indexes, are unchanged, and each tool is one of the agent's specs, unedited. Otherwise the run ends with `run.error` coded `request_invalid` (new), before `step.started` and with no model call charged.
- The token limits that do not depend on the request are checked before the pipeline; the input bound and the output allowance are computed on the prepared request.
- The prepared request is a view: the transcript, the run state, the save points, the conversation store, the events and `RunResult` keep the untransformed one. Recovery from a `model` save point of an agent with such a hook charges the untransformed request's input bound and the output tokens left, without the fit test.

An agent without a `prepareModel` hook sends the same requests as before, and run states serialized before this change resume unchanged.
