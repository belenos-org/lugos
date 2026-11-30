---
'@lugos/a2ui': minor
---

First `@lugos/a2ui` API: `readCatalog` reads the application's closed A2UI v1.0 catalogue and throws `LugosConfigError`, naming the place, for anything outside the supported scope (including the official basic catalogue); `checkMessages` returns the errors of one complete `createSurface` payload and never throws; `a2uiPayload(catalog)` is a Standard Schema tool output that turns invalid interfaces into `output_invalid`; `a2uiActivity(catalog)` carries valid surfaces as `a2ui-surface` activity snapshots.
