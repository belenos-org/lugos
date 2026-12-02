# AGENTS.md — examples

Rules for `examples/`, on top of the [root contract](../AGENTS.md). The [test rules of the packages](../packages/AGENTS.md#tests) apply here too.

- **Examples are executed in CI.** Each folder runs offline through its test file; keep it runnable and keep its README in step with its code.
- **Examples use only entry points**, as an application would, and show the safe pattern: `write` and `external` tools behind approval, conversation ids derived from the user and the thread, never the thread alone.
- **Generated cassettes.** `reader-conversation/cassettes/` holds synthetic cassettes written by its `write-cassettes.ts`: change them only by running that generator in the pinned container, never by hand.
- **Live recordings.** `golden-live/` records against the real provider only through `scripts/ci-local.sh record-golden`, with the maintainer's approval and key. Its replay test runs on the recording of 2026-12-02; a new recording replaces every cassette and `report.json` together, with the same approval.
- **No secrets** in examples, cassettes or reports; project ids are replaced by `00000000-0000-4000-8000-000000000000`.
