# Divergences

Every intended difference between a language implementation and the reference implementation ([ADR 0018](../docs/decisions/0018-multi-language-ports.md), sections 3 and 4). A parity-map gap `divergence D-n` names one of these rows; each row states the difference, its reason and its decision. A difference that is not listed here is a defect.

| ID | Difference | Reason | Decision |
|---|---|---|---|
| D-1 | The `name` and `message` of an error raised by caller code (a tool, a hook, a model port) are the host language's, so an event fixture whose scenario raises one marks those fields as host-specific and the comparison skips them. Error codes, the names of lugos's own errors and the messages lugos writes are identical in every language. | Each language names and words its own exceptions; rewriting them would hide the caller's error. | ADR 0018, section 3 (accepted 2026-12-04) |
