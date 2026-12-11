---
"@lugos/testing": minor
---

`runHandleContract(wrap)` and its type `AgentWrapper`, in `@lugos/testing/contracts` (ADR 0028): the run-handle protocol an agent wrapper keeps, as runner-agnostic `{ name, run }` cases. `wrap(agent)` returns the wrapper under test; the cases check that `result` alone runs the run, that the events are re-yielded unchanged, that a second consumer gets `run_consumed`, that `result` read while iterating waits for the iteration, that breaking out before `result` aborts the model call and after it lets the run end, and that the caller's signal and run options reach the inner run. `tracedAgent`, `auditedAgent` and `scoredAgent` are checked with it.
