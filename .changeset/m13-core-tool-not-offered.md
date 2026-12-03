---
"@lugos/core": minor
---

A tool hidden at a step is refused (M13, ADR 0016, section 5).

- `ToolErrorCode` gains `tool_not_offered`. A call to one of the agent's tools that the step's `prepareModel` hooks did not offer never runs; it gets an error result with that code, and the run goes on. A name that is not one of the agent's tools still gets `unknown_tool`. Without a `prepareModel` hook nothing changes.
- The offered names are kept in the run state but not serialized: after a recovery from a `reply` save point, every tool of the agent is accepted for that step's calls. Tool selection is therefore not an authorization boundary across a recovery; a caller who narrows tools per tenant or by effect also denies those calls in `beforeTool`.
