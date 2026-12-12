# Changelog: lugos in Rust

The `lugos-*` crates on crates.io share one version, through `[workspace.package]` ([versioning](../docs/versioning.md#python-and-rust)). Each section names the conformance pin the version follows and its parity counts, as [ADR 0023](../docs/decisions/0023-multi-language-release-policy.md) §2 asks; between releases the repository carries the next version's pre-release, which is not on crates.io. Each crate's README lists what breaks since the last release; `cargo semver-checks` runs against it before a release ([releasing](../docs/releasing.md#rust-cratesio)).

## 0.2.0-dev (unreleased, next: 0.2.0)

The repository numbers the crates `0.2.0-dev`, a pre-release that is not on crates.io, so that no build of the tree passes for the registry's last release (`lugos-9tm.12`).

Follows the reference at `0cbacf6b`; 969 of 1057 reference entries ported ([parity map](../conformance/parity/rust.md)), divergences D-3, D-5, D-7, D-10, D-34, D-35, D-36, D-49, D-53 and D-59 ([compatibility](../docs/compatibility.md)).

- **Added: the AG-UI handler and router** (milestone M23, [ADR 0029](../docs/decisions/0029-web-framework-plugins.md)): `lugos-ag-ui`, with `agui_events`, `agui_handler` and `agui_router` (agents by name, approvals over an `AguiDesk`, the queue), installed from the repository until it reaches crates.io.
- **Added: the axum plugin** (milestone M23, [ADR 0029](../docs/decisions/0029-web-framework-plugins.md), section 5): `lugos-axum`, whose `lugos_router` gives those routes as an `axum::Router`, installed from the repository until it reaches crates.io. It depends on axum 0.8 without its default features.
- **Added: the protocol ports** (milestone M22, [ADR 0027](../docs/decisions/0027-rust-protocol-ports.md)): `lugos-mcp` and `lugos-a2a`, installed from the repository until they reach crates.io; take every lugos crate from that one source ([install](README.md#install)).
- **Added: images, files and tool content** (milestone M21, [ADR 0026](../docs/decisions/0026-media-ports-python-rust.md)): `RunInput` with image and file parts, `tool_content`, `is_tool_content`, `request_byte_length_with` and `CompactionOptions::media_tokens`. Rust 0.1.1 refuses a record that holds them.
- **Changed:** `HttpTransport`, `HttpRequest` and `HttpResponse` move to `lugos-core`, and `lugos-provider-http` re-exports them under the same names, so one transport serves the provider and the MCP and A2A clients.
- **Changed, breaking:** `Agent::run` and the wrappers' `run` (`AuditedAgent`, `TracedAgent`, `ScoredAgent`, `Traceable`) take `impl Into<RunInput>`; `RunCase::input` is a `RunInput` and `RunCase` no longer implements `Default`; `ToolResult` gains `content`; `SettledOutcome` and `ToolResultKind` are `#[non_exhaustive]` and grow. The crate READMEs list each change.
- **Fixed** (`lugos-hkn`): when a process died during a tool call approved with an edited input, or when that call returned a form, the next attempt ran with the model's input. The request now shows the input the call runs with, and the retry runs with it, its integers exact. An edited input that cannot be read back refuses the resume. **Finish the upgrade before a person approves such a retry**: a process on an earlier version, given a state saved by this one, shows the edited input and still runs the original.
- **Fixed** (`lugos-8d1`): declining a form returned by a call that may already have run gave the model `denied`; it now gives `tool_outcome_unknown`, and the form's request carries `outcome_unknown` ([ADR 0008](../docs/decisions/0008-durable-runs.md#amendment-of-2026-12-12-what-the-question-about-a-retried-call-keeps)).

## 0.1.1 (9 December 2026)

Follows the reference at `a912c290`; 796 of 831 reference entries ported (the parity map of `c91c9dde`, the commit it was published from). The eleven crates of waves 1 to 3 (`lugos-core`, `lugos-testing`, `lugos-provider-http`, `lugos-tools`, `lugos-hitl`, `lugos-rag`, `lugos-evals`, `lugos-otel`, `lugos-context`, `lugos-models`, `lugos-governance`), each with its SBOM. It replaces 0.1.0, yanked the same day: it required a serde version that was itself yanked.
