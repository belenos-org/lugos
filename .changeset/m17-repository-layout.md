---
"@lugos/a2a": patch
"@lugos/a2ui": patch
"@lugos/ag-ui": patch
"@lugos/context": patch
"@lugos/core": patch
"@lugos/elysia": patch
"@lugos/evals": patch
"@lugos/governance": patch
"@lugos/hitl": patch
"@lugos/mcp": patch
"@lugos/models": patch
"@lugos/otel": patch
"@lugos/provider-http": patch
"@lugos/rag": patch
"@lugos/testing": patch
"@lugos/tools": patch
---

The repository holds one folder per language (M17, ADR 0019): the TypeScript packages are under `typescript/packages/`. Each manifest's `homepage` and `repository.directory`, and the README links to the usage tests, name the new folder. Nothing else changes; the links of 0.9.0 into `tree/main/packages/` no longer resolve.
