---
"@lugos/core": minor
"@lugos/hitl": minor
---

Who asked, who acts, who approved, and rights asked again at the start (M24 T4, ADR 0030, section 5). Every field is optional.

- `defineAgent({ authorize, authorizeTimeoutMs })`: `authorize(request, { context, signal })` is asked before each tool call start that an approval allows, at the resume and at each recovery. `deny` gives the model `denied`, or `tool_outcome_unknown` when the call may have run. A throw, the end of the time limit or any other answer holds the call: the run stops with the same request, marked `held: n`, and its stored answer serves the next resume. `beforeTool` is still not asked again about an approved call.
- `desk.durableRun({ parties: { agent, user? } })` keeps the parties on the run record; an answer takes `approver` and `authorization: { type, reference, validUntil? }`. The tool receives them as `ctx.approval`. A value shaped like a signed token is refused. Past its `validUntil`, read at the resume and again on the agent's clock just before the start, an approval starts nothing and the run asks again.
- `runStatus` reads `stranded`, not `interrupted`, for a run whose every request is held.
- A `decision` event may name the hook `authorize` and a `requestId`: an exhaustive `switch` on `HookName` or `ToolOutcome` gains members.
- `ApprovalRequest` gains `began?: true`, on a form that a `write` or `external` tool returned with no `carry`: a refusal can tell that the call had begun.
- `desk.record` takes a held form without `asker`, and `desk.answer` accepts a repeated answer after its `validUntil`.
- When the input of a call that may have run, or had returned a form, no longer passes the tool's validation, the model receives `tool_outcome_unknown` instead of `input_invalid`.

**Upgrading:** finish the upgrade of every process before you rely on `authorize`. An earlier version resumes an approved call without asking it.
