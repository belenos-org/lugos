---
'@lugos/core': minor
---

Structured output: an agent with an `output` schema (a Standard Schema that implements Standard JSON Schema, or `{ schema, validate }`) requests JSON and returns a typed `result.output`; an invalid answer ends with `run.error` (`output_invalid`). A throwing middleware or an `interrupt` from an `after*` hook now ends the run with `run.error` instead of rejecting `result`.
