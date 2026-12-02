---
'@lugos/evals': minor
---

`noForbiddenSource` refuses a predicate `forbidden` together with a `cited` accessor with `LugosConfigError`: a predicate judges retrieved passages only, so `cited` was ignored. List the forbidden ids to check citations too.
