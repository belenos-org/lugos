# M15 — first tests observed red (FR-LANG42)

Each capability's first test in each language was written before the code it drives, and run
while that code did not exist yet (or was a stub returning an empty value), so that it failed on
its own assertion. Each row is written before the code. The column "Missing at start" names an
element of the language's API snapshot (`api/python/<name>.pyi`, `api/rust/<name>.txt`, written
from T11 and T18) that did not exist when the test was written; `scripts/test/m15-evidence.test.ts`
checks, once the snapshots exist, that each named test exists and carries its criterion and that
the snapshot has the named element.

| Capability | Criterion | Language | First test | Snapshot | Missing at start | Base | First failing assertion |
|---|---|---|---|---|---|---|---|
| Canonical JSON | FR-LANG3 | python | `python/testing/tests/conformance/test_canonical.py` | `api/python/testing.pyi` | `canonical` | `c6cc285` | `assertEqual` on the first case's bytes: `b''` from the stub `canonical` returning `""`, against the case's canonical text (every case listed) |
| Wire round trips | FR-LANG8 | python | `python/core/tests/unit/test_wire.py` | `api/python/core.pyi` | `event_from_json` | `c6cc285` | `assertEqual` on the `run.started` case: `'{}'` from the stub `event_to_json` returning `{}`, and `LugosError not raised` for a malformed event from the stub `event_from_json` |
| Event fixtures | FR-LANG9 | python | `python/testing/tests/conformance/test_event_fixtures.py` | `api/python/core.pyi` | `define_agent` | `c6cc285` | `assertEqual` on the canonical lines of `text-run/streamed-text.jsonl`: one line (the result) from the stub run that yielded no event, against eight |
| Canonical JSON | FR-LANG3 | rust | `rust/testing/tests/conformance_canonical.rs` | `api/rust/testing.txt` | `canonical` | `6f7e3c4` | `assert_eq!` on the first case's text: `""` from the stub `canonical` returning an empty string, against the case's canonical text (and `""` against `18446744073709552000` for `u64::MAX`) |
| Wire round trips | FR-LANG20 | rust | `rust/core/tests/conformance_wire.rs` | `api/rust/core.txt` | `AgentEvent` | `6f7e3c4` | `assert_eq!` on the `run.started` case: `Err("invalid value: map, expected map with a single key")` from the variants derived without their serde representation, against the case's JSON |
| Event fixtures | FR-LANG21 | rust | `rust/testing/tests/conformance_events.rs` | `api/rust/core.txt` | `define_agent` | `6f7e3c4` | `assert_eq!` on the canonical lines of `text-run/streamed-text.jsonl`: one line (the result) from the stub run that yielded no event, against eight |
| Idioms (frozen events, `match`) | FR-LANG18 | python | `python/core/tests/unit/test_events.py` | `api/python/core.pyi` | `ToolCalled` | `6f7e3c4` | `assertEqual` on the `tool.call` case: `'step.started'` from the stub `event_from_json`, which read every new event type as `StepStarted`, against `'tool.call'` (and likewise for `object.delta`, `tool.result`, `decision`, `interrupt`, `run.error`) |
| Idioms (`#[non_exhaustive]`) | FR-LANG26 | rust | `rust/core/src/lib.rs` (the two `compile_fail` doctests of the crate documentation) | `api/rust/core.txt` | `AgentEvent::RunError` | `ce7771b` | `cargo test --doc`: "Test compiled successfully, but it's marked `compile_fail`" for both doctests, observed with `#[non_exhaustive]` removed from `AgentEvent` and from `AgentOptions` (the attributes came with T12b, so the red is shown by removing them; restored before the commit) |
| Seeded random | FR-LANG13 | python | `python/testing/tests/conformance/test_seeded.py` | `api/python/testing.pyi` | `seeded_random` | `1ae15d5` | `assertEqual` on the draws of `seeded.json`: `[0.0, …]` from the stub `next` returning `0.0`, against `[0.8064455091953278, …]`; and `1 != 5` for `int` |
| Pure state machine | FR-LANG13 | python | `python/core/tests/unit/test_transition.py` | `api/python/core.pyi` | `ToolOutcome` | `1ae15d5` | `assertEqual` on the commands of the failed model call: `()` from the stub `transition` returning no command, against `(Emit(UsageReported(…)), …)` |
| Prepare-model command | FR-CTX3, FR-CTX31 | python | `python/core/tests/unit/test_prepare_model.py` | `api/python/core.pyi` | `PreparedRequest` | `1ae15d5` | `assertEqual` on the commands of a run without a preparing middleware: `[]` from the stub `transition`, against `['Persist', 'RunStarted', …]` |
