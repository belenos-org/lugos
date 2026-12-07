# @lugos/a2a

## 0.9.0

### Minor Changes

- e3cb318: `connectA2a` checks a resumed `INPUT_REQUIRED` round: the stored `carry` must be `{ taskId, contextId, round }` with an integer `round` of at least 1 (else `tool_failed`), and the answer an object holding only a string `reply` (else `input_invalid`), and nothing is sent otherwise. A tool call asks at most `maxRounds` times (default 10); the next `INPUT_REQUIRED` ends it with `tool_failed`. An approved unknown-outcome retry starts over at round 0 with the same `messageId`, `<idempotencyKey>:0`.
- 78dc4a3: Add `connectA2a`: a remote A2A 1.0 agent over JSON-RPC as one lugos tool, through the caller's `fetch` only. The card is read once at connection; the first JSON-RPC 1.0 interface is selected and must be on the card's origin unless listed in `origins`; no redirect is followed; `A2A-Version` and `Content-Type` are refused in `headers`. A tool call is one blocking `SendMessage` with `messageId` `<idempotencyKey>:<round>`; a completed task or a direct message is a value `{ text, data?, files?, taskId?, contextId? }` (raw bytes by size only), other states and errors are `tool_failed` values, and a task in `INPUT_REQUIRED` is a returned ask whose resume continues the same task. New types: `A2aOptions`, `A2aConnection`, `A2aCardInfo`.
- lugos 0.9.0, the first published release. Every `@lugos/*` package shares one version. The public API is the one 1.0 will freeze, but 0.9 makes no stability promise yet: until 1.0.0, a breaking change is a minor release and anything else a patch, as [docs/versioning.md](https://github.com/belenos-org/lugos/blob/main/docs/versioning.md) says. Each package has a guide in `docs/guides/`, and `docs/standards.md` lists the standards it follows and their versions. Each archive ships its licence texts and a CycloneDX SBOM.
- 217eaa2: Every type named in a public signature is now exported by its entry point, so callers can name it (ADR 0013, section 1): `ApprovalPredicate`, `CheckpointPoint` and `ToolOutcome` from `@lugos/core`; `DeskOptions`, `InterruptEvent` and `Parsed` from `@lugos/hitl`; `Fetch` from `@lugos/mcp` and `@lugos/a2a`; `JsonObject` and `MaxTokensField` from `@lugos/provider-http`. `check-api` now fails when an entry point's export names a type that entry point does not export.

### Patch Changes

- 8a89f78: Create the `@lugos/a2a` package, depending on `@a2a-js/sdk` 1.3.0. It exports nothing yet; its M7 API follows (ADR 0011).
- Updated dependencies [8d9f573]
- Updated dependencies [b83dd44]
- Updated dependencies [f3f1a10]
- Updated dependencies [37cda99]
- Updated dependencies [a9107a9]
- Updated dependencies [9e0efdd]
- Updated dependencies [1f18c71]
- Updated dependencies [89274f4]
- Updated dependencies [64c8437]
- Updated dependencies [c8a4578]
- Updated dependencies [c8a4578]
- Updated dependencies [c8a4578]
- Updated dependencies [3263b66]
- Updated dependencies [b2f37db]
- Updated dependencies [ad1776c]
- Updated dependencies [7b950d3]
- Updated dependencies [307b7dc]
- Updated dependencies [c07e7fc]
- Updated dependencies [2dc061d]
- Updated dependencies [c973b5c]
- Updated dependencies [d57bea3]
- Updated dependencies [538b5cc]
- Updated dependencies
- Updated dependencies [217eaa2]
- Updated dependencies [ca9e814]
- Updated dependencies [bbe3828]
- Updated dependencies [3cfd00a]
  - @lugos/core@0.9.0
