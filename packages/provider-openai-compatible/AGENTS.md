# AGENTS.md — @lugos/provider-openai-compatible

Rules for the provider, on top of the [root contract](../../AGENTS.md) and the [package rules](../AGENTS.md).

- **Wire names stay in `src/mapping`.** Provider names such as `choices`, `finish_reason` or `max_tokens` never leave the mapping layer; the rest of lugos sees only core types.
- **The key is read at each request** through the caller's `apiKey` callback, never stored, logged or written to a cassette.
- **Cassettes.** Hand-written cassettes under `test/cassettes/` are generated fixtures in the provider's wire format. Recorded cassettes (`test/cassettes/live/`, `test/cassettes/live-m4/`) change only by re-recording against the real provider, which needs the maintainer's approval; `scripts/ci-local.sh check` scans every cassette for secrets before a commit.
- **Live sessions.** Files under `test/live/` reach the real network. Only `scripts/ci-local.sh live [smoke|completion-tokens]` runs them, with the maintainer's key typed at a hidden prompt. Their names do not match `*.test.ts`, so the suites never pick them up. Observations from a live session are data, not assertions: a provider that ignores a field must not fail the session.
- **No default endpoint or model.** The caller always passes `baseURL` and a model id.
