---
'@lugos/a2ui': patch
'@lugos/ag-ui': patch
'@lugos/core': patch
'@lugos/elysia': patch
'@lugos/evals': patch
'@lugos/hitl': patch
'@lugos/provider-openai-compatible': patch
'@lugos/rag': patch
'@lugos/testing': patch
'@lugos/tools': patch
---

Every package declares `"engines": { "node": ">=22" }`, the oldest Node line it is tested on. CI now also runs the test suite on Node 24 and Node 26. Bun is not declared in `engines`, because package managers do not enforce that key; the README states the supported Bun version.
