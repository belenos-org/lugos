# Roadmap

The milestones of lugos and what each one delivered. The current state of the work is in [docs/context/README.md](context/README.md); each milestone's specification is in [plan.md](context/plan.md).


| Milestone | Scope |
|---|---|
| M0 (accepted) | Decisions, repository, CI, licence checks |
| M1 (accepted) | `core`, `testing`, `provider-http`, the `agent-with-tool` example |
| M2 (accepted) | `tools`, `rag`, `hitl`, basic scorers, provider authentication modes, the `golden-set` example |
| M3 (accepted) | `ag-ui`, `a2ui`, `elysia`, the grounding guard, the `reader-conversation` and `summary-to-validate` examples |
| M4 (accepted) | Trusted conversation: tool-only answers, held text, a conversation store, elicitation through a resume, `evals`: JSONL datasets, Markdown reports and CI thresholds |
| M5 (accepted) | Durable runs: a run store port with leases, idempotency keys for `write` and `external` tools, recovery at every save point, and run statuses mapped to MCP tasks and A2A task states |
| M6 (accepted) | `mcp` (client of MCP 2026-07-28) and `otel` (GenAI semantic conventions `v0.1.0`), returned asks in the core |
| M7 (accepted) | An Open Responses provider adapter and an A2A client |
| M8 (accepted) | An open model boundary: provider data, a Messages API model, any endpoint and caller identity |
| M9 (accepted) | API freeze, versioning policy, guides, a standards conformance table, archives with SBOMs tested on every runtime, `1.0` |
| M10 (accepted) | Usage tests as the SDK's executable documentation, with fault catalogues |
| M11 (accepted) | An evaluation loop from production runs: cases from finished runs, trajectory and judge scorers, feedback records |
| M12 (accepted) | `models`: fallback, routing, response caching and rate limiting of model calls, a prompt source; token details and error codes |
| M13 (accepted) | `context`: the `prepareModel` request hook, compaction, tool selection and redaction; the todo and agent tools; usage reported by a tool; cache hints through `body` |
| M14 (accepted) | `governance`: managed stores that delete, prune and list per tenant, scoped views, erasure by subject, audited agent, desk and stores, encrypting store wrappers; GenAI metrics and trace propagation in `otel`; `meta` in `mcp` |
| M15 (accepted) | Python and Rust implementations of eight packages, gated by a cross-language suite: the reference's tests as the specification, parity maps, shared fixtures and durable runs across languages |
| M16 (accepted) | The follow-ups of M13 to M15 |
| M17 (accepted) | One folder per language: `typescript/`, `python/`, `rust/` |
| M18 (approved) | Python and Rust implementations of `models`, `context` and `governance` |
