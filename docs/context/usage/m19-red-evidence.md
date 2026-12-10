# M19 — first tests observed red (FR-PRO20)

Each criterion's first test is written before the code it drives, and run while that code does
not exist yet or is a stub returning an empty value, so that it fails on its own assertion. Each
row is written before the code. `scripts/test/m19-evidence.test.ts` (`FR-PRO20:`, M19 T10) checks
that each row names a criterion of M19 and a first test that exists and carries the criterion's
ID; once M19 is in exit, it also checks that every criterion has a row ("gates" for the criteria
checked by the gate tests under `scripts/test/`).

## Gates (T1)

The wave-4 gates and the pin window (ADR 0024 §5 and §6). The gate tests run with `bun test
<file>` in the pinned Bun image; the base is the commit the task started from.

| Criterion | Language | First test | What was missing | Base | First failing assertion |
|---|---|---|---|---|---|
| FR-PRO0 | gates | `scripts/test/m19-evidence.test.ts` (`FR-PRO0:`) | no M19 entry in `conformance/unpinned.json` | `8bac2d53` | `toEqual` on the window's M19 gate tests: `[]` against the nine pinned gate tests of ADR 0024 §5 |
| FR-PRO1 | gates | `scripts/test/parity-wave4.test.ts` (`FR-PRO1:`) | `WAVE_4`, `presentWave4`, `languageWaveOf`, the `m19` of `waveStatuses` and `ParityInput.language` and `wave4Status` of `scripts/lib/parity.ts` as stubs (`[]`, `[]`, `waveOf`, `null`, both ignored) | `8bac2d53` | `toEqual` on `WAVE_4`: `[]` against `['a2ui', 'ag-ui', 'elysia', 'mcp', 'a2a']` |
| FR-PRO2 | gates | `scripts/test/parity-wave4.test.ts` (`FR-PRO2:`) | `waveThresholds` reading wave 4 as wave 3; the wave-4 targets of `SIZE_TARGETS_PY` and tripwires of `SIZE_TRIPWIRES_PY` | `8bac2d53` | `toEqual` on the planted wave-4 usage at 89 %: the wave-3 row's problems (`models: 0 of 1 counted usage entries ported`) against `mcp: 89 of 100 counted usage entries ported`; and `toMatchObject` on `SIZE_TARGETS_PY`: the eleven earlier keys against `a2ui: 700, 'ag-ui': 1900, mcp: 1200, a2a: 850` |
| FR-PRO3 | gates | `scripts/test/deps-python-edges.test.ts` (`FR-PRO3:`) | the `pythonLugos` key of `dependency-graph.json` and its reading by `scripts/lib/deps-python.ts` (declared in `PythonRules`, never read) | `8bac2d53` | `toEqual` on `graph['@lugos/ag-ui'].pythonLugos`: `undefined` against `['@lugos/hitl']` |
| FR-PRO8 | gates | `scripts/test/interop-protocols.test.ts` (`FR-PRO8:`) | `scripts/interop-protocols.ts` as a stub (`checkStreams` finding no problem and skipping nothing, no command line), and no `interop-protocols.ts` line in the `interop` stage | `8bac2d53` | `toEqual` on the faithful check's status, stderr and stdout: `''` against the success line; on the check of a tree with no writer: `skipped: false` against `true`; on the stage's lines: `[]` against the two new lines |

FR-PRT0 (M18), narrowed in the same task: with the nine window entries in place and
`scripts/test/m18-evidence.test.ts` itself taken out of the window, its `windowProblems` gave
`[]` expected against ten problems ("changed by M19 T1 (lugos-lpi.2.1), not an M18 task" for
each entry, and "not a pinned gate test ADR 0021 §2 names" for `parity.test.ts` and
`parity-wave3.test.ts`), before the narrowing let an entry of a later milestone pass under a
maintainer's row.

## Fixtures (T2)

The wave-4 fixtures (ADR 0024 §4). The test runs with `bun test <file>` in the pinned Bun image,
against a stub `scripts/conformance/wave4/index.ts` whose `wave4Fixtures` returned an empty map
and whose `wave4Problems` returned `[]`.

| Criterion | Language | First test | What was missing | Base | First failing assertion |
|---|---|---|---|---|---|
| FR-PRO4 | gates | `scripts/test/conformance/wave4.test.ts` (`FR-PRO4:`) | `scripts/conformance/wave4/` as a stub (no file written, no problem found) | `cd38a063` | `toBe` on the files written under `conformance/fixtures/a2ui/`: `false` against `true` |

The planted MCP case was also seen red on its own assertion, with the generator written but
`mcpProblems` left out of `wave4Problems`: `toHaveLength(1)` on the problems of a tree whose
recorded `mcp-name` header was changed, received length 0.

## The plant first (A4)

Before any other change of T1, at `8bac2d53`, a planted `python/a2ui` distribution (manifest
with the pin's `Conformance` URL, licence copies, an empty `__init__.py`, a README) and the
Python map's five `out-of-scope` rows replaced by the 73 per-file `pending T3` to `pending T7`
rows; `scripts/ci-local.sh test-bun`, then removed. Failing pinned tests: `parity.test.ts` (three
tests), `parity-wave3.test.ts` (`FR-PRT1:`, `FR-PRT2:`), `m18-evidence.test.ts` (`FR-PRT0:`),
`readme-languages.test.ts` (`FR-LANG41:`), `usage-languages.test.ts` (`FR-LANG44:`), all among
the nine; and, outside them, `m16-evidence.test.ts` (`FR-FU17:`), `compatibility.test.ts` and
`compatibility-corpus.test.ts` (one test each). The last three fail on data the task itself
changes, not on their assertions: FR-FU17 on `runParityCheck`'s errors (the wave-4 rows, which
`scripts/lib/parity.ts` did not yet read for Python) and the two compatibility tests on
`docs/compatibility.md`, which `bun scripts/compatibility.ts --write` regenerates from the map
(827 of 972 entries ported in Python). The plant was run again on T1's tree, with
`scripts/lib/parity.ts` amended and `docs/compatibility.md` regenerated: the three pass unchanged,
and the failing pinned tests are `python-test.test.ts`, `readme-languages.test.ts` and
`licences-languages.test.ts` (the planted package is not registered, documented or installed, as
T3 does), and `parity-wave3.test.ts` (`FR-PRT1:`, whose `waveStatuses` literal lacked `m19`, then
amended through its window entry), all among the nine.

## lugos-a2ui (T3)

The Python tests run with `python -m unittest discover -s tests -t .` from `python/a2ui`, in the
uv 3.11 image with `--network=none`, against the package with its public names in place and
every function a stub: `read_catalog` returning an empty `Catalog`, `check_messages` returning
`[]`, `a2ui_payload` accepting every value as `{}` and `a2ui_activity` returning `None`. Seventeen
of the twenty tests failed, each on its assertion; FR-UI1 (`[]` for a valid payload) and the two
package tests passed against the stubs, as expected.

| Criterion | Language | First test | What was missing | Base | First failing assertion |
|---|---|---|---|---|---|
| FR-PRO5 | python | `python/a2ui/tests/conformance/test_a2ui_fixtures.py` (`FR-PRO5:`, `test_payloads`) | `check_messages`, `read_catalog` (stubs) | `cee32306` | `assertEqual` on the first planted payload: `('unknown component', [])` against its recorded error (`VALIDATION_FAILED`, `answer`, `/0/createSurface/components/8/component`, `unknown component Image`); `test_vectors` likewise on `test_custom_catalog_1_0` |
| FR-PRO6 | python | `python/a2ui/tests/acceptance/test_identifiers_and_repair.py` (`FR-PRO6:`, `test_identifiers`, `test_repair`) | `check_messages`, `a2ui_payload`, `a2ui_activity` (stubs) | `cee32306` | `assertEqual` on `1a`: `('1a', [])` against its `VALIDATION_FAILED` error; on the first tool result's code: `None` against `'output_invalid'` |
| FR-PRO18 | python | `python/a2ui/tests/test_package.py` (`FR-PRO18:`, `test_usage`) | a usage test for a name of `__all__` (a planted `Planted` added to `__all__`, then removed) | `cee32306` | `assertEqual` on the unused names: `['Planted']` against `[]` |

The ported reference entries failed the same way against the stubs: FR-UI2 (`0 not greater than
0 : unknown component`), FR-UI3 (`[]` against the one `the value cannot be read` error), FR-UI4
(`None is not an instance of LugosConfigError : /catalogId`), FR-UI5 (`None` against the
activity of `call-7`) and the eight other usage entries. The unit tests of
`tests/unit/test_messages_text.py`, written after the code, were seen red on their assertions
with faults planted in the source, then restored: `String(value)` and `JSON.stringify` written as
Python's `str`, and a dictionary key that is not a string read as JSON data.

## A2A (T7)

`lugos-a2a` (ADR 0024 §4). The tests run with `python -m unittest` in `python/a2a`, in the uv
3.11 image with no network, against a stub `lugos.a2a` whose `connect_a2a` returned a tool with
an empty description and input schema, whose `execute` returned `{}` and sent nothing, and an
empty card. FR-PRO17's A2A case is the second process of `conformance/fixtures/a2a/runs/
input-required/`, seen red then green inside T7.

| Criterion | Language | First test | What was missing | Base | First failing assertion |
|---|---|---|---|---|---|
| FR-PRO15 | python | `python/a2a/tests/conformance/test_exchanges.py` (`FR-PRO15:`) | `connect_a2a`, the card rules and the `SendMessage` wire, as the stub | `cee32306` | `assertEqual` on the tool of each of the 11 exchanges: `description` `''` against the fixture's `Answers questions about the weather.` and its skills (11 failures) |
| FR-PRO16 | python | `python/a2a/tests/acceptance/test_boundaries.py` (`FR-PRO16:`) | the card, origin and redirect checks, as the stub | `cee32306` | `assertRaises`: `LugosError not raised` for the card without a JSON-RPC interface, protocol 2.0, the unreachable agent and the 307 to the card; `LugosConfigError not raised` for the unlisted origin |
| FR-PRO17 | python | `python/a2a/tests/conformance/test_resume.py` (`FR-PRO17:`) | the resumed round of a tool call, as the stub | `cee32306` | `assertEqual` on the resumed events: line 2's `tool.result` output `{}` against the fixture's `{"contextId": "00000000-0000-4000-8000-000000000002", …}` |
| FR-PRO18 | python | `python/a2a/tests/test_package.py` (`FR-PRO18:`) | a usage test naming `A2aEndpoint` and `A2aSkill` (the connect usage test held them under other names) | `cee32306` | `assertEqual` on the unused names: `['A2aEndpoint', 'A2aSkill']` against `[]` |

## lugos-mcp (T6)

The MCP client (ADR 0024 §4). Each test runs with `python -m unittest` from `python/mcp` in the
uv 3.11 image (`python/.venv`), against a stub `lugos.mcp` whose `connect_mcp` sent nothing and
returned a connection without tools, unless the row says otherwise.

| Criterion | Language | First test | What was missing | Base | First failing assertion |
|---|---|---|---|---|---|
| FR-PRO13 | python | `python/mcp/tests/conformance/test_scenarios.py` (`FR-PRO13:`) | `connect_mcp` (the stub) | `cee32306` | `assertEqual` on the requests sent, for six of the seven scenarios: `[]` against the reference's three to nine requests; for `sep-2322-client-request-state`, the replay's own `assert` that the first run interrupted |
| FR-PRO14 | python | `python/mcp/tests/acceptance/test_failures.py` (`FR-PRO14:`) | the 3xx branch of `Wire._answer` (D-51), withdrawn (`if False:`) from the written wire layer, with a 307 whose body is a valid JSON-RPC answer | `cee32306` | `assertIn` on the `mcp_unavailable` message: `'HTTP 307, a redirect lugos does not follow'` not found in `'… answered HTTP 307 without a JSON-RPC answer'` |
| FR-PRO17 | python | `python/mcp/tests/conformance/test_resume.py` (`FR-PRO17:`) | the resume branch of `start_of` (a carry read back into the retry), withdrawn: every carry read as one lugos did not write | `cee32306` | `assertEqual` on the requests sent against `outgoing.json`: the reference's third request, the `tools/call` retry with `inputResponses` and `requestState` `request-state-canary-5f1c`, missing; then green with the branch restored, the tampered case included |
| FR-PRO18 | python | `python/mcp/tests/test_package.py` (`FR-PRO18:`) | the usage tests (`tests/usage/test_*.py` moved out of the tree) | `cee32306` | `assertEqual` on the unused names: `['McpConnection', 'McpToolInfo', 'connect_mcp']` against `[]` |
| FR-PRO21 | python | `python/mcp/tests/acceptance/test_listing.py` (`FR-PRO21:`) | the trust decision of `_tools_of`, withdrawn (`trusted = True` for every tool) | `cee32306` | `assertEqual` on the effects pinned under `trust=False`: `('count', 'read')` against `('count', 'external')` |

The wire layer (`_domain`, `_runtime`) was written after FR-PRO13's red and before the tests of
FR-PRO14, FR-PRO17, FR-PRO18 and FR-PRO21, so their rows record the branch each test drives
withdrawn from the written code, the test run red on its assertion, then the branch restored and
the test run green; the reference's entries (FR-CF1 to FR-CF5, the unit and usage entries) were
ported against the written code and pass.

## lugos-ag-ui (T4)

The Python tests run with `python -m unittest discover -s tests -t .` from `python/ag-ui`, in the
uv 3.11 image with `--network=none`, against the package with its public names in place and every
function a stub: `agui_events` returning `[]`, `agui_event_to_json` returning `{}`,
`read_run_input` returning `None`, and `agui_handler` returning a `Serve` that answers 599 with an
empty body. The acceptance tests wait on the handler through a 5-second `within`, so a stub that
never answers fails on an assertion rather than hanging. The gate test runs with `bun test <file>`
in the pinned Bun image.

| Criterion | Language | First test | What was missing | Base | First failing assertion |
|---|---|---|---|---|---|
| FR-PRO7 | python | `python/ag-ui/tests/conformance/test_agui_fixtures.py` (`FR-PRO7:`, `test_events`, `test_null_omission`, `test_exchanges`) | `agui_events`, `agui_event_to_json`, `agui_handler` (stubs) | `a287c899` | `assertEqual` on the first event case: `('…/before-tool-hangs.jsonl#0', [])` against its recorded frames; on the first null-omission case: `{}` against `{'type': 'RUN_STARTED', 'threadId': 'thread_1', 'runId': 'run_1'}`; on `new-run`: status 599, no content type, `''` against 200, `text/event-stream` and its frames |
| FR-PRO8 | gates | `scripts/test/interop-protocols.test.ts` (`FR-PRO8:`, the schema entry) | the schema check of `streamProblems` (the `schemaProblems` line taken out of `scripts/interop-protocols.ts`) | `a287c899` | `toEqual` on the problems of five planted streams: five "does not validate against conformance/ag-ui/schema.json" problems expected, four other problems received (the client's step error, its `invalid_type` and `invalid_value`, a top-level `null`) and none for the unknown event type |
| FR-PRO9 | python | `python/ag-ui/tests/acceptance/test_serve.py` (`FR-PRO9:`, `test_refusals`) | `agui_handler` (stub) | `a287c899` | `assertEqual` on the answers: `[(599, None, ''), …]` against `[(400, 'text/plain; charset=utf-8', 'The body is not a valid RunAgentInput.'), …]` |
| FR-PRO10 | python | `python/ag-ui/tests/acceptance/test_serve.py` (`FR-PRO10:`, `test_new_run`, `test_resumed_run`) | `agui_handler` (stub) | `a287c899` | `AssertionError` "the tool call did not happen within 5 s" for the new run; `None` against `'RUN_STARTED'` for the resumed run's first frame |
| FR-PRO18 | python | `python/ag-ui/tests/test_package.py` (`FR-PRO18:`, `test_usage`) | the usage tests | `a287c899` | `assertEqual` on the unused names: the 34 names of `__all__` against `[]` |
| FR-PRO22 | python | `python/ag-ui/tests/acceptance/test_serve.py` (`FR-PRO22:`, `test_release`) | `agui_handler` (stub) | `a287c899` | `assertEqual` on the log of the first resume: `['answered 599']` against `['run.started', 'usage', 'run.error', 'released', 'answered 200']` |

The ported reference entries (13 strict, 28 usage) were written after the code, from the reference
tests' literals, and passed on their first run; the FR-PRO10 body case was rewritten so that it
closes the body without firing the signal, and passed. The usage module
`test_read_agui_events_as_typed_values.py` (`Ports: none`) failed twice on its own expected
values, each corrected from the reference's `mapping.ts` (`parentMessageId` is the open reply,
`TOOL_CALL_RESULT` has `role: 'tool'`, a run with no usage reports zero tokens), not from the code.

## lugos-ag-ui router and ASGI (T5)

The Python tests run with `python -m unittest` from `python/ag-ui`, in the uv 3.11 image with
`--network=none`, against the package with its new public names in place and every new function a
stub: `agui_router` returning a `Serve` that answers 599 with an empty body, `asgi_app` returning an
application that sends nothing, and `_domain/resume.py`'s functions returning empty values. The
acceptance tests wait through a 5-second `within`, so a stub that never answers fails on an
assertion rather than hanging. FR-PRO17's AG-UI case is `conformance/fixtures/ag-ui/runs/approval/`,
seen red then green inside T5.

| Criterion | Language | First test | What was missing | Base | First failing assertion |
|---|---|---|---|---|---|
| FR-PRO10 | python | `python/ag-ui/tests/acceptance/test_asgi.py` (`FR-PRO10:`, `test_new_run`, `test_resumed_run`) | `asgi_app` (stub) | `a25d08cd` | `AssertionError` "the tool call did not happen within 5 s", for the new run and for the resumed run |
| FR-PRO11 | python | `python/ag-ui/tests/conformance/test_router_fixtures.py` (`FR-PRO11:`, `test_exchanges`); `python/ag-ui/tests/acceptance/test_router.py` (`FR-PRO11:`, `test_refusals`, `test_construction`, `test_not_found`) | `agui_router` (stub) | `a25d08cd` | `assertEqual` on each of the 15 router exchanges, first `run`: `(599, None, '')` against `(200, 'text/event-stream', …)`; the interrupts listed by the two runs: `(0, 0)` against `(1, 1)`; `LugosConfigError not raised` for a missing hook; the six answers `(599, None, '')` against five `(404, 'text/plain; charset=utf-8', 'Not found.')` and one `Unknown agent.` |
| FR-PRO12 | python | `python/ag-ui/tests/acceptance/test_asgi.py` (`FR-PRO12:`, `test_driver`) | `asgi_app` (stub) | `a25d08cd` | `assertEqual` on the types of the messages sent: `[]` against `['http.response.start']` |
| FR-PRO17 | python | `python/ag-ui/tests/conformance/test_resume.py` (`FR-PRO17:`, `test_resume`, `test_refused`) | `agui_router` (stub) | `a25d08cd` | `assertEqual` on the resumed answer: `[599, None, '']` against `[200, 'text/event-stream', …]` (the reference's frames); on the refused one: `[599, None, '']` against `[403, 'text/plain; charset=utf-8', 'The actor may not answer these requests.']` |
| FR-PRO18 | python | `python/ag-ui/tests/test_package.py` (`FR-PRO18:`, `test_usage`) | usage tests naming the new public names | `a25d08cd` | `assertEqual` on the unused names: `['AguiApprovals', 'AguiAssignContext', 'AguiRefusal', 'AsgiApp', 'agui_router', 'asgi_app']` against `[]` |

The router, `_domain/resume.py` and `asgi_app` were then written, and the tests above passed on
their first run against the code. The 31 reference entries of `packages/elysia` (17 strict, 14
usage) were ported after the code, from the reference tests' literals, as T4's were.

## The three resume cases together (T8)

FR-PRO17's three cases were each seen red then green in their own task (T5, T6, T7 above). T8
runs them together: `scripts/ci-local.sh all` on `a6903cb3` (exit 0, 201.3 s) ran
`python/mcp/tests/conformance/test_resume.py`, `python/a2a/tests/conformance/test_resume.py` and
`python/ag-ui/tests/conformance/test_resume.py` in one `py-test` run on CPython 3.11 and one
`py-test-latest` run on 3.14, all passing, and its `interop` stage passed. No code changed in T8,
so it has no red row of its own.

## Coverage, documents and the FastAPI check (T9)

The coverage registration of the four wave-4 packages (FR-PRO19): `PY_COVERED` already held them,
each added by the task that created its directory (T3, T4, T6, T7), so the red was observed with
`coverageProblems` of the new test as a stub returning `[]`, against its planted registrations, as
M18 T10 did for FR-PRT18. The test runs with `bun test ./scripts/test/m19-coverage.test.ts` in the
pinned Bun image.

| Criterion | Language | First test | What was missing | Base | First failing assertion |
|---|---|---|---|---|---|
| FR-PRO19 | gates | `scripts/test/m19-coverage.test.ts` (`FR-PRO19:`) | the check of `PY_COVERED` and `PY_COVERAGE_THRESHOLDS` against `vitest.config.ts` for `a2ui`, `ag-ui`, `mcp` and `a2a` (`coverageProblems` a stub returning `[]`) | `a6903cb3` | `toEqual` on the planted Python list without `mcp`: `[]` against `python/mcp: not covered` |

The thresholds themselves are enforced by `py-test` on coverage.py's reports. On `a6903cb3` with
T9's changes, CPython 3.11: `a2ui` 100.00 % of lines (407 / 407) and 100.00 % of branches
(164 / 164); `ag-ui` 98.51 % (858 / 871) and 93.25 % (235 / 252); `mcp` 97.51 % (470 / 482) and
92.94 % (158 / 170); `a2a` 96.50 % (303 / 314) and 91.11 % (82 / 90). The thresholds are 90 % of
lines and 85 % of branches.

**FastAPI, checked by hand (FR-PRO12, FastAPI part).** On 10 Dec 2026, in a throwaway virtual
environment outside the tree (the session's scratch folder), with FastAPI 0.166.0, Starlette
1.10.0, uvicorn 0.56.0 and httpx 0.29.0 downloaded from PyPI on CPython 3.14.10 (the one network
use of M19, NFR-PRO1), and `lugos-core`, `lugos-testing`, `lugos-hitl` and `lugos-ag-ui` read from
the tree's `src/` folders through `PYTHONPATH`. The module was `python/ag-ui/README.md`'s router
block (without its offline driver) followed by its FastAPI block, both verbatim:
`api.mount("/lugos", asgi_app(router))`. Starlette's `TestClient`: `POST
/lugos/agents/harbour/runs` answered 200 `text/event-stream` with the frames `RUN_STARTED`,
`STEP_STARTED`, `TEXT_MESSAGE_START`, `TEXT_MESSAGE_CONTENT`, `TEXT_MESSAGE_END`, `CUSTOM`,
`STEP_FINISHED`, `RUN_FINISHED`, each `data: <json>`; `GET /lugos/approvals` as `editor` answered
200 `application/json;charset=utf-8` `[]`; an unknown agent under the mount answered 404 `Unknown
agent.`; the same path outside the mount answered FastAPI's 404. Then `uvicorn harbour:api` on
127.0.0.1, with `--lifespan on` (startup completed), driven by `curl`: the same run streamed the
same eight frames, `RUN_STARTED` to `RUN_FINISHED` with outcome `success` and result `Opens at
8:00.`, and the queue answered `[]`. Outcome: passed. Nothing entered `uv.lock`, a `pyproject.toml`
or the tree.

## Exit evidence (T10)

The record's own check (FR-PRO20): `scripts/test/m19-evidence.test.ts` gained its `FR-PRO20:`
test, written first with `recordRows` and `recordProblems` as stubs returning `[]`, then run with
`bun test ./scripts/test/m19-evidence.test.ts` in the pinned Bun image.

| Criterion | Language | First test | What was missing | Base | First failing assertion |
|---|---|---|---|---|---|
| FR-PRO20 | gates | `scripts/test/m19-evidence.test.ts` (`FR-PRO20:`) | `recordRows` and `recordProblems` (stubs returning `[]`) | `bfa18f15` | `toBeGreaterThan(0)` on the rows read from this record: received `0` |

With the check written and M19 still in progress, it found four rows of the A2A (T7) table whose
language was written `Python` where every other row writes `python`; their language cell was
made `python`, no other cell changed. Then, with M19 in exit, it failed on the two problems the
exit adds, `no row for FR-PRO20 (gates)` and `no "Checked in T10" section`, until the row above
and the section below were written.

## Checked in T10

On 2026-12-10, T10 checked every row above with `scripts/test/m19-evidence.test.ts` (FR-PRO20)
with M19 in exit: each row names a criterion of M19 in the language the criterion names (`gates`
or `python`), a first test that exists and carries the criterion's ID, the commit its task
started from and its first failing assertion, and every one of the 23 criteria has a row (31 rows
in all; FR-PRO8, FR-PRO10, FR-PRO17 and FR-PRO18 have one in each task that drove them). Two
parts of criteria have no red row, as the specification allows: T8 changed no code (its section
above), and FR-PRO12's FastAPI part is a check by hand, outside `ci-local.sh`, recorded in T9's
section above (10 Dec 2026: FastAPI 0.166.0, Starlette 1.10.0, uvicorn 0.56.0, httpx 0.29.0,
CPython 3.14.10; passed). The green of each row is `scripts/ci-local.sh all` on the commit that
holds this section (exit 0), with `check-criteria` reporting M19 23 of 23 covered and
`check-parity` with M19 in exit: Python 966 of 972 entries, wave 4 139 of 141 (`a2ui` 14 / 14,
`ag-ui` 41 / 41, `elysia` 31 / 31 in `python/ag-ui/tests`, `mcp` 27 / 27, `a2a` 26 / 28, its two
gaps D-49), no gap pending.

### Test-first slips

The rows above record each criterion's first red. Some code was written before the tests that
cover it; the section intros above say so, and they are gathered here. The rows are not
rewritten:

- **T3** (`lugos-a2ui`): the unit tests of `tests/unit/test_messages_text.py` were written after
  the code; they were seen red with faults planted in the source, then restored.
- **T4** (`lugos-ag-ui`): the 41 ported reference entries were written after the code and passed
  on their first run; the usage module `test_read_agui_events_as_typed_values.py` failed twice on
  its own expected values, each corrected from the reference's `mapping.ts`, not from the code.
- **T5** (router and ASGI): the router, `_domain/resume.py` and `asgi_app` were written after the
  rows' reds against stubs; the 31 `elysia` entries were ported after the code.
- **T6** (`lugos-mcp`): the wire layer was written after FR-PRO13's red and before the tests of
  FR-PRO14, FR-PRO17, FR-PRO18 and FR-PRO21; their reds were produced by withdrawing from the
  written code the branch each test drives, then restoring it.

Each slip concerns code under a criterion whose first test is recorded red above; no criterion
lacks a red.

## T11 corrections (lugos-lpi.2.13)

The independent judgment of M19 (T11) on `aedadccd` found a deep body that raised instead of
getting 400 (F3), agent names decoded twice by `asgi_app` and the router (F4), and two weak
assertions (F5). Each test below was written or strengthened first and run with
`python3 -m unittest` from `python/ag-ui` on the host's CPython 3.14.10, with `PYTHONPATH` on the
worktree's `python/*/src`; the green is `scripts/ci-local.sh all` on the commit that holds this
section. The F4 expectations come from the reference's route, read in Elysia 1.4.32's code: it
matches `/agents/:name/runs` on the still-encoded path of `Request.url` and decodes the parameter
once with `fast-decode-uri-component` after turning `%2F` into `%252F` (`decodePathParameter`),
and a malformed escape or bytes that are not UTF-8 give `null`, so `Unknown agent.`.

| Criterion | Language | First test | What was missing | Base | First failing assertion |
|---|---|---|---|---|---|
| FR-PRO9 | python | `python/ag-ui/tests/acceptance/test_serve.py` (`FR-PRO9:`, `test_refusals`, its body of 200,000 nested arrays) | the 400 for a body nested deeper than the JSON parser's stack (`agui_handler` caught `ValueError` only) | `aedadccd` | none reached: the handler raised `RecursionError` "Stack overflow (used 8148 kB) while decoding a JSON array from a unicode string" before the `assertEqual` against `(400, 'text/plain; charset=utf-8', 'The body is not a valid RunAgentInput.')` |
| FR-PRO12 | python | `python/ag-ui/tests/acceptance/test_asgi.py` (`FR-PRO12:`, `test_encoded_paths`) | `raw_path`, or `path` encoded again, in the URL `asgi_app` builds; the router's single decoding with `%2F` kept and `Unknown agent.` for a malformed name | `aedadccd` | `assertEqual` on `/agents/x?y/runs` with `raw_path` `/agents/x%3Fy/runs`: `(404, 'Not found.', [])` against `(200, 'served', ['http://lugos.test/agents/x%3Fy/runs'])`; with `asgi.py` fixed and the router not yet, on `a%2Fb`: `(404, 'Unknown agent.', [])` against `(200, 'served', ['http://lugos.test/agents/a%2Fb/runs'])` |
| FR-PRO10 | python | `python/ag-ui/tests/acceptance/test_serve.py` (`FR-PRO10:`, `test_resumed_run`) | an assertion that the run gave events after the cancel point (`tool.result` first, `run.finished` last) while the body delivered none | `aedadccd` | with a planted fault (`_Frames.aclose` no longer clearing `reading`), `assertEqual` on the frames read after the cancel: eight frames, the first `TOOL_CALL_RESULT`, against `[]`; source restored |
| FR-PRO22 | python | `python/ag-ui/tests/acceptance/test_serve.py` (`FR-PRO22:`, `test_release`) | a mark logged as the handler returns, before any await, so that "before the 500" is strictly ordered | `aedadccd` | with a planted fault (the release moved into the 500's body, run as it is read), `assertEqual` on the third resume: `(['returned 500', 'released', 'answered 500'], 500)` against `(['released', 'returned 500', 'answered 500'], 500)`; the test at `aedadccd` passed with the same fault; source restored |

The earlier `assertIsNone(await reader.next())` of FR-PRO10 also failed with the `aclose` fault
above; what it did not show is that the run gave any event after the cancel point, so it passed
just as well for a body that was simply over.

The "Base" cells of T4, T5, T6 and T7 above name the commit each task started from. Those tasks
ran in parallel worktrees and their commits were rebased onto one another before they landed,
so a cell is not the parent of the task's commit in the history.

## T11 corrections (lugos-lpi.2.12)

The independent judgment of `aedadccd` (T11) found that `connect_mcp` listed `tools/list` pages
for as long as the server gave a cursor (F1), that an MCP answer in a JSON body was read whatever
its JSON-RPC id (F2), that FR-PRO21's untrusted case set approval itself (F6), and three minor
points in `mcp` and `a2a`. Each test was written first and run with `python -m unittest` in the
uv 3.11 image (`python/.venv`) against the code of `aedadccd`; the expected values come from the
official MCP client SDK 2.4.0 (`Client._walkPages`, `DEFAULT_LIST_MAX_PAGES = 64`,
`Protocol._onresponse`), the A2A SDK 1.3.0 (`json.id !== rpcRequest.id`) and the reference's
`connect.ts` (`Number.isInteger(maxRounds)`), never from the Python code.

| Criterion | Language | First test | What was missing | Base | First failing assertion |
|---|---|---|---|---|---|
| FR-PRO14 | python | `python/mcp/tests/acceptance/test_failures.py` (`test_pages_and_answer_ids`) | the SDK's end of the walk: a page repeating the previous page's tools and its own cursor (F1) | `aedadccd` | `assertEqual` on the tools `include` saw: `['first', 'second', 'second', …]` (101 names, the test server's guard ending the listing after 100 pages) against `['first', 'second']` |
| FR-PRO14 | python | `python/mcp/tests/acceptance/test_failures.py` (`test_pages_and_answer_ids`) | the SDK's `listMaxPages` cap of 64 pages, mapped to `mcp_unavailable` (F1), with the repeat check above written | `aedadccd` | `assertRaises(LugosError)`: `LugosError not raised` for 65 tools in pages of one, all 65 listed |
| FR-PRO14 | python | `python/mcp/tests/acceptance/test_failures.py` (`test_pages_and_answer_ids`) | the JSON-RPC id check of an answer in a JSON body (F2, D-52) | `aedadccd` | `assertRaises(LugosError)`: `LugosError not raised` for each of the ids `lugos-other:0`, `0` and none, the stray answer read as the `tools/list` result |
| FR-PRO21 | python | `python/mcp/tests/acceptance/test_listing.py` (`FR-PRO21:`) | the trust rule deciding approval (F6): the reworked test gates every tool call but a read, the same policy for the trusted and the untrusted connection, instead of `needs_approval=lambda _: True`; red with the trust decision of `_tools_of` planted as `trusted = True` | `aedadccd` | `assertEqual` on the interrupts' effects: `[]` against `['external']`, the untrusted `lookup` run as a read without approval |
| FR-PRO16 | python | `python/a2a/tests/acceptance/test_boundaries.py` (`test_closed_redirect_and_exact_ids`) | closing the body of a 3xx answer in `lugos.a2a` | `aedadccd` | `assertIsNone` on the unread body generator's frame: a live frame, the body never closed |
| FR-PRO16 | python | `python/a2a/tests/acceptance/test_boundaries.py` (`test_closed_redirect_and_exact_ids`) | the A2A SDK's strict id comparison (`true` is not `1`), with the 3xx close written | `aedadccd` | `assertEqual` on the tool calls' messages: `None` (a value: the answer with id `true` accepted) against `the remote agent weather: Error: JSON-RPC response ID mismatch for method SendMessage. Expected 1, got true.` |

`max_rounds=2.5` (and NaN) was accepted where the reference's `Number.isInteger` refuses it. It is
checked where each package already checks its options, in test modules that carry no M19
criterion, so it has no row: `python/mcp/tests/usage/test_connect_to_a_server.py`
(`test_refused_options`, the port of the reference's entry on a fractional `maxRounds`) failed
on `assertEqual` on the requests sent, two `server/discover` requests against `[]`, after its
2.5 and NaN subtests raised `mcp_unavailable` instead of `LugosConfigError`;
`python/a2a/tests/acceptance/test_connect.py` (`test_refusals`) failed on `assertRaises`:
`LugosConfigError not raised` for 2.5, then on the card request it sent. Both pass the value
through `getattr`, since pyright refuses a `float` there.

Each was green once its fix was written, with every other test of `mcp` and `a2a` passing; the
green of every row is `scripts/ci-local.sh all` on the commit that holds this section (exit 0).
