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
