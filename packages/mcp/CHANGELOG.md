# @lugos/mcp

## 0.9.0

### Minor Changes

- d9cfb92: Add `connectMcp(options)`, which connects to an MCP 2026-07-28 server through the caller's `fetch`, with the official client SDK pinned and no fallback to older versions. It lists every tool once, as core `Tool`s named `prefix + name`, with the server's description and `inputSchema` verbatim. A name outside `^[a-zA-Z0-9_-]{1,64}$`, a name listed twice, or an `effects` key that names no tool rejects with `LugosConfigError`. Annotations set the effect and `idempotent` only when the caller sets `trust`; otherwise tools are `external` and not idempotent. A failed tool call (`isError`, protocol or transport error) comes back as a `tool_failed` value. A server that cannot be reached or does not speak 2026-07-28 rejects with `LugosError` code `mcp_unavailable`. New types: `McpOptions`, `McpConnection`, `McpToolInfo`.
- 6ee0a83: A server's form questions during a tool call become interrupts. The resume retries `tools/call` with `inputResponses` and the exact `requestState`; `maxRounds` is enforced; URL-mode elicitations, sampling, roots and invalid forms end the call `tool_failed`; an answer that fails the form ends it `input_invalid`.
- lugos 0.9.0, the first published release. Every `@lugos/*` package shares one version. The public API is the one 1.0 will freeze, but 0.9 makes no stability promise yet: until 1.0.0, a breaking change is a minor release and anything else a patch, as [docs/versioning.md](https://github.com/belenos-org/lugos/blob/main/docs/versioning.md) says. Each package has a guide in `docs/guides/`, and `docs/standards.md` lists the standards it follows and their versions. Each archive ships its licence texts and a CycloneDX SBOM.
- 217eaa2: Every type named in a public signature is now exported by its entry point, so callers can name it (ADR 0013, section 1): `ApprovalPredicate`, `CheckpointPoint` and `ToolOutcome` from `@lugos/core`; `DeskOptions`, `InterruptEvent` and `Parsed` from `@lugos/hitl`; `Fetch` from `@lugos/mcp` and `@lugos/a2a`; `JsonObject` and `MaxTokensField` from `@lugos/provider-http`. `check-api` now fails when an entry point's export names a type that entry point does not export.

### Patch Changes

- c973b5c: A JSON object is now a plain object: a returned ask whose form or `carry` holds a `Date`, a `BigInt` or a class instance ends the tool call `tool_failed` instead of storing a value that JSON would change. `@lugos/core` exports `randomIds`, the default `IdGen`. `@lugos/mcp` gives each connection's request ids a prefix from a new option `ids` (default `randomIds`), so a retry after a restart never repeats the first request's JSON-RPC id, as MCP 2026-07-28 requires.
- b10c307: Create the `@lugos/mcp` and `@lugos/otel` packages. They export nothing yet; their M6 API follows (ADR 0010).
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
- Updated dependencies [8a23e45]
- Updated dependencies [2d79fda]
- Updated dependencies [c8a4578]
- Updated dependencies [c8a4578]
- Updated dependencies [3263b66]
- Updated dependencies [d3ee5da]
- Updated dependencies [463bf59]
- Updated dependencies [b2f37db]
- Updated dependencies [ad1776c]
- Updated dependencies [7b950d3]
- Updated dependencies [307b7dc]
- Updated dependencies [5068f0e]
- Updated dependencies [c07e7fc]
- Updated dependencies [2dc061d]
- Updated dependencies [e60853d]
- Updated dependencies [0dbe55b]
- Updated dependencies [c973b5c]
- Updated dependencies [7e0fb72]
- Updated dependencies [d57bea3]
- Updated dependencies [538b5cc]
- Updated dependencies
- Updated dependencies [217eaa2]
- Updated dependencies [ca9e814]
- Updated dependencies [bbe3828]
- Updated dependencies [3cfd00a]
  - @lugos/core@0.9.0
  - @lugos/hitl@0.9.0
