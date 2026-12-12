---
"@lugos/core": patch
---

A recovery asks the `beforeTool` hook again, and its answer may have changed since the process died, for example a quota (`lugos-hlq`; ADR 0008, section 5, amended on 12 December 2026). The API is unchanged.

- A `write` or `external` tool call whose outcome was saved keeps that outcome, whatever the hook answers, and raises no question.
- When the hook denies or guides a call that had begun and may have run, the model receives `tool_outcome_unknown` with the hook's reason or feedback, instead of `denied` or the feedback alone.
- When the hook interrupts such a call, the approval request carries `outcomeUnknown`: it takes no edited input, and its denial gives `tool_outcome_unknown`.

A call that had not begun is unchanged.
