---
"@lugos/ag-ui": patch
---

`RUN_FINISHED` no longer carries `result: null` (M21 T11). A run whose output is `null` now finishes without `result`, as one with no output does, because AG-UI's event schema forbids `null` there. Any other output is still sent as `result`.
