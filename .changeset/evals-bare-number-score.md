---
'@lugos/evals': patch
---

A scorer that returns something other than `{ score }` or `{ notScored }`, such as a bare number, now rejects with `LugosConfigError` naming the scorer instead of a `TypeError`.
