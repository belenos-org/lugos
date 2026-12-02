---
'@lugos/core': minor
'@lugos/hitl': minor
'@lugos/mcp': minor
'@lugos/a2a': minor
'@lugos/provider-http': minor
---

Every type named in a public signature is now exported by its entry point, so callers can name it (ADR 0013, section 1): `ApprovalPredicate`, `CheckpointPoint` and `ToolOutcome` from `@lugos/core`; `DeskOptions`, `InterruptEvent` and `Parsed` from `@lugos/hitl`; `Fetch` from `@lugos/mcp` and `@lugos/a2a`; `JsonObject` and `MaxTokensField` from `@lugos/provider-http`. `check-api` now fails when an entry point's export names a type that entry point does not export.
