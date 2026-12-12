---
"@lugos/core": patch
---

Two fixes for a `write` or `external` tool call that runs again (ADR 0008, section 4, amended on 12 December 2026); the API is unchanged.

- A human's edited input is kept (`lugos-hkn`). When a process died during a call approved with an edited input, the question about its unknown outcome showed the model's input and the approved retry ran with it. An edited call that returned a form lost its edit too, even with no crash. The request's `call.input` now holds the input the call runs with, and the retry runs with it.
- A form returned by a call that may already have run carries `outcomeUnknown` (`lugos-8d1`). Declined, cancelled or expired, the model receives `tool_outcome_unknown` instead of `denied`. A client that reads `outcomeUnknown` must therefore look at `elicitation` first.

**Upgrade order.** Runs saved by an earlier version resume; an edit they had already lost is not recovered, and the question shows the input that will run. A resume whose edited input cannot be read back is refused with `LugosConfigError`. TypeScript reads an integer above 2^53 rounded, in a state that a Python or Rust process saved too. **Finish the upgrade before a person approves such a retry**: a process on an earlier version, given a state saved by this one, shows the edited input and still runs the original.
