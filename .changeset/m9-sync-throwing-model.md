---
'@lugos/core': patch
---

A `ModelPort` whose `stream()` throws before returning its stream now fails the model call like a stream that rejects: the run ends with `run.error` (honouring `requestSent: false`), instead of `run.result` rejecting.
