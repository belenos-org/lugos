# M23 — first tests observed red (FR-PLG14)

Each criterion's first test is written before the code it drives and run without that code, so
that it fails on its own assertion. `scripts/test/m23-evidence.test.ts` (`FR-PLG14:`) checks that
each row names a criterion of M23 in one of its languages (`gates` for a gate test under
`scripts/test/`), a test that exists and carries its ID, its base commit and its first failing
assertion; once M23 is in exit, also that every criterion has a row in each of its languages.

## Gates (T1, `lugos-6dg.1`)

`bun test scripts/test/m23-evidence.test.ts` in the pinned Bun image. For FR-PLG1 and FR-PLG2 the
four scripts they drive were put back to the base.

| Criterion | Language | First test | What was missing | Base | First failing assertion |
|---|---|---|---|---|---|
| FR-PLG0 | gates | `scripts/test/m23-evidence.test.ts` (`FR-PLG0:`) | the window entries of the amended gate tests | `00c0de17` | `toEqual` on `checkReference`: `[]` against one "differs from the pin record" line per amended file |
| FR-PLG1 | gates | `scripts/test/m23-evidence.test.ts` (`FR-PLG1:`) | the `typing-extensions` row of `LICENCE_EXCEPTIONS`, and its use in `licences-python.ts` | `00c0de17` | `toEqual` on `typing-extensions` under PSF-2.0: `[]` against "is not in the allow-list" |
| FR-PLG2 | gates | `scripts/test/m23-evidence.test.ts` (`FR-PLG2:`) | `rustLugos` in `deps-rust.ts`, the third-party import rule of `deps-python.ts` | `00c0de17` | `toEqual` on the plugins' own use: `[]` against "`@lugos/ag-ui` may not depend on `@lugos/hitl`"; then, with the key read, on the planted `import fastapi` of `lugos-ag-ui`, which nothing reported |
| FR-PLG14 | gates | `scripts/test/m23-evidence.test.ts` (`FR-PLG14:`) | this record | `00c0de17` | `toBe` on the record's existence: `true` against `false` |

## `lugos-fastapi` (T2, `lugos-6dg.2`)

`python -m unittest` in the pinned uv 3.11 image. For FR-PLG3 to FR-PLG7 `lugos_router` was a stub
that returned an empty `APIRouter`. Four planted faults in the real router were then each caught:
no replay of the body (FR-PLG4), no wait at shutdown (FR-PLG6), the raw path dropped (FR-PLG7), and
a client gone during its upload left to raise.

The gate also showed that the closure check of `check-licences` did not read the exception table for
Python, as it does for Rust: FR-PLG1's test was extended and failed on `['typing-extensions',
'other']` against `['other']` before `checkPythonClosureLicences` read it.

| Criterion | Language | First test | What was missing | Base | First failing assertion |
|---|---|---|---|---|---|
| FR-PLG3 | python | `python/fastapi/tests/conformance/test_router_fixtures.py` (`FR-PLG3:`) | the routes of `lugos_router` | `06a88da9` | `assertEqual` on the first exchange: `(404, 'application/json')` against `(200, 'text/event-stream')` |
| FR-PLG4 | python | `python/fastapi/tests/acceptance/test_dependencies.py` (`FR-PLG4:`) | the routes of `lugos_router` | `06a88da9` | `assertEqual` on a refused run: `(404, {'detail': 'Not Found'})` against `(401, {'detail': 'Who are you?'})` |
| FR-PLG5 | python | `python/fastapi/tests/acceptance/test_telemetry.py` (`FR-PLG5:`) | the routes of `lugos_router` | `06a88da9` | `assertEqual` on the status of the run: `404` against `200` |
| FR-PLG6 | python | `python/fastapi/tests/acceptance/test_shutdown.py` (`FR-PLG6:`) | the routes of `lugos_router` | `06a88da9` | `assertEqual` on the status of the first run: `404` against `200` |
| FR-PLG7 | python | `python/fastapi/tests/acceptance/test_paths.py` (`FR-PLG7:`) | the routes of `lugos_router` | `06a88da9` | `assertEqual` on the status for `x%3Fy`: `404` against `200` |
| FR-PLG13 | python | `python/fastapi/tests/test_package.py` (`FR-PLG13:`) | the usage test | `06a88da9` | `assertEqual` on the unused public names: `['lugos_router']` against `[]` |

## D-60 closed (T3, `lugos-6dg.3`)

The two ported entries passed at once, since T2 had written what they compare. Each was then seen
to fail on a planted fault: the queue route removed from `lugos_router`, and `import fastapi` added
to a module of `lugos.ag_ui` (`Items in the first set but not the second: 'fastapi'`).

| Criterion | Language | First test | What was missing | Base | First failing assertion |
|---|---|---|---|---|---|
| FR-PLG8 | python | `python/fastapi/tests/acceptance/test_divergence.py` (`FR-PLG8:`) | the closing of D-60 in `conformance/divergences.md` and the parity map | `cd1bcef2` | `assertTrue` on the row of D-60 starting with `**Closed`: `False is not true` |

## `lugos-ag-ui` (T4, `lugos-6dg.4`)

`cargo test -p lugos-ag-ui --offline --test <file>` in the pinned Rust 1.85.1 image, over a stub
crate with the final types: `agui_events` returned an empty list, and `agui_handler` answered 501
with an empty body without calling `spawn`. FR-PLG13's test ran against a README that held its
title alone.

| Criterion | Language | First test | What was missing | Base | First failing assertion |
|---|---|---|---|---|---|
| FR-PLG9 | rust | `rust/ag-ui/tests/conformance_fixtures.rs` (`FR-PLG9:`) | the mapping of `agui_events` | `47a3bc82` | `assert_eq!` on the first recorded run's events: `[]` against its eight frames |
| FR-PLG10 | rust | `rust/ag-ui/tests/acceptance_detached_runs.rs` (`FR-PLG10:`) | the work of `agui_handler` in `spawn` | `47a3bc82` | `assert!` on the claim of the resumed run: "the hook claimed the run before any answer" |
| FR-PLG13 | rust | `rust/ag-ui/tests/unit_readme.rs` (`FR-PLG13:`) | the README | `47a3bc82` | `assert!` on the status line saying "not published": `status line: ""` |

Seven planted faults in the handler were then each caught: no abort for a new run, the residual
not driven, the claim not released, the response body driving the run, the work in the returned
future instead of `spawn`, a resumed run aborted as a new one, and a pump that stops once nobody
reads. FR-PLG10's tests failed on each, but for the claim not released, which FR-FU6, FR-FU7 and
the usage test of a refused resume caught.

## The router of `lugos-ag-ui` (T5, `lugos-6dg.5`)

Same command and image, over a stub `agui_router` that answered 404 `Not found.` to everything.

| Criterion | Language | First test | What was missing | Base | First failing assertion |
|---|---|---|---|---|---|
| FR-PLG11 | rust | `rust/ag-ui/tests/conformance_router.rs` (`FR-PLG11:`) | `agui_router` | `3f75cbe1` | `assert_eq!` on the answer to the recorded exchange "run": 404 `Not found.` against 200 and its recorded frames |

Its two other tests failed on the same assertion: the reference's interrupted run resumed (404
against 200) and the refused resume (404 against 403). The ported entries of `@lugos/elysia` ran
against the same stub and failed too, but for the two of the pure `unit_resume.rs`.

Eighteen planted faults in the router were then each caught: `can_answer` skipped; a refused resume
that still records, or still claims; the claim kept after a refused start; an expired request
accepted, or refused; `%2F` decoded, the path decoded before its route, a name that is not UTF-8
read leniently, a malformed escape kept; the work outside `spawn`; the answers written before
`start`; the asker not bound; another agent's run served; a conflict ignored; a contradiction not
checked; a question answered by anyone; and `on_refusal` not awaited. The lenient name passed at
first: the ported path test now serves agents under the names a lenient decoder would give.

## `lugos-axum` (T6, `lugos-6dg.6`)

`cargo test -p lugos-axum --offline --locked` in the pinned Rust 1.85.1 image, over a stub
`lugos_router` that returned an empty `axum::Router`. FR-PLG13's test ran against a README that held
its title alone.

| Criterion | Language | First test | What was missing | Base | First failing assertion |
|---|---|---|---|---|---|
| FR-PLG12 | rust | `rust/axum/tests/conformance_router.rs` (`FR-PLG12:`) | the routes of `lugos_router` | `8507714d` | `assert_eq!` on the answer to the recorded exchange "run": axum's empty 404 against 200 and its recorded frames |
| FR-PLG13 | rust | `rust/axum/tests/unit_readme.rs` (`FR-PLG13:`) | the README | `8507714d` | `assert!` on the status line saying "not published": `status line: ""` |

The eleven acceptance tests of the crate and the ported comparison with `agui_router` failed on the
same stub. The other ported entry, that no module of `lugos-ag-ui` names axum, held from the start:
it was seen red with a planted `use axum::Router;` in that crate.

Sixteen planted faults were then each caught: the decoded name used; the body dropped without
reaching the handler's; the limit ignored; the headers lost, a repeated one read or written once,
one that is not UTF-8 dropped; the prefix left in the URL, the query dropped; `spawn` bypassed; a
`Host` read as a path; `HEAD` not served as `GET`; a queue without approvals; a `prefix` ignored; a
header that HTTP cannot carry dropped in silence; and axum named in `lugos-ag-ui`.

## Real servers, checked by hand (T7, `lugos-6dg.7`)

ADR 0029 §7 keeps both servers out of the gates. Each check ran on 12 Dec 2026 in a throwaway
folder outside the tree, on 127.0.0.1, with packages downloaded from PyPI or crates.io and the
lugos sources read from the tree; nothing entered a lockfile. Both applications nested the router
under `/lugos`, behind an authentication that reads `x-user`, with a body limit of 2,000 bytes, a
`publish` tool that needs the approval of `editor` and a `look` tool that does not, each lasting
3 seconds. One script of raw HTTP requests drove both.

- **Python:** FastAPI 0.168.0, Starlette 1.10.0, uvicorn 0.56.0 with `--lifespan on`, CPython
  3.14.10, on `8507714d`.
- **Rust:** axum 0.8.9 and its `serve`, tokio 1.54.2, tokio-util 0.7.20, hyper 1.13.1, Rust 1.85.1,
  on the commit that adds `lugos-axum`.

| Request | uvicorn | `axum::serve` |
|---|---|---|
| No `x-user`; a body above the limit; `text/plain` | 401, 413, 415; `start` not called | the same |
| Agents `nobody`, `a%2Fb`, `%zz`, `%ff` | 404 `Unknown agent.` | the same |
| Path `a/b` | lugos's 404 `Not found.` | axum's empty 404 |
| Agent `x%3Fy` | 200, eight frames, `RUN_STARTED` to `RUN_FINISHED` | the same |
| `GET` on a run route | 405 | 405 |
| A run of `publish`, then the editor's queue | one interrupt; one request | the same |
| The client of a new run leaves while `look` runs | the tool saw the abort | the same |
| Another user answers the request | 403; the tool did not run | the same |
| The editor approves and leaves, then the server gets SIGTERM | the tool ended, then the application's lifespan closed, after 2.2 s | the server stopped with one run left, the tool ended, then `TaskTracker::wait` returned, after 2.2 s |

Outcome: passed.

## Exit evidence (T8, `lugos-6dg.8`)

With M23 *in exit*, `FR-PLG14:` requires a row for each criterion in each language it names, and
`check-parity` requires that no Rust wave-5 gap is pending. Both passed at once: each task had
written its rows before its code was merged, so nothing is reconstructed here. FR-PLG0 holds at
this commit: no reference package changed, `uv.lock` gained the 11 distributions and `Cargo.lock`
the ten crates ADR 0029 names, and the window holds the files it approves.

- Parity: Python 1,064 of 1,071 entries, Rust 969 of 1,057, its `ag-ui` (44) and `elysia` (38)
  complete, with no new divergence, and D-60 closed.
- Counted lines: `lugos-fastapi` 98 (target 250), the Rust `lugos-ag-ui` 1,486 (2,100),
  `lugos-axum` 77 (350).

The pin moves in the next commit, as data.

## Findings of the independent judgment (T9 and T10, `lugos-6dg.10`)

The judgment of `0cbacf6b` returned "needs correction", 58.75 of 100, with seven findings. These
tests are beside the criteria's own, so they carry no ID. Each was run before its fix.

- **J1, blocking: a `Host` header chose the agent.** `asgi_app` put the header in the URL as sent, so
  a run for `public` with `Host: shop.test/agents/payroll/runs?` ran `payroll`, past a FastAPI
  dependency on its path. Red: `test_host_is_never_a_path` (`python/ag-ui/tests/acceptance/test_asgi.py`)
  and `test_host` (`python/fastapi/tests/acceptance/test_paths.py`), `assertEqual` on the URL the
  hook read. The host must now be a name or an address with an optional port, else the server's
  address is used. Beyond the finding, a target with no leading `/` (`x/agents/payroll/runs`) did the
  same: it now gets 404, seen red with that line taken out.
- **J2, blocking: time grew with the square of the path.** Red: `test_long_paths`, an encoded path of
  60 KB not answered within 5 s. The end of the raw path is now found by its decoded length,
  counted back once; the whole suite of `lugos-fastapi` then takes 0.3 s.
- **J3: a dependency's background tasks were dropped.** Red: `test_background_tasks`, `(200, [])`
  against `(200, ['RUN_FINISHED'])`.
- **J4: two gate rules had no failing case.** `scripts/test/m23-fixes.test.ts` plants one for Rust's
  wave-5 thresholds and one for a wheel's third-party requirements. The rules were right, so each test
  passed at once and was seen red with its rule taken out.
- **J5: 403 before 409 was untested in Rust.** `a_stranger_is_refused_before_a_contradiction_is_told`
  (`rust/ag-ui/tests/unit_resume_order.rs`) passed at once, and was seen red with the two checks swapped.
- **J6: Rust took `"status": { "resolved": null }` for `"resolved"`.** Red: `a_body_is_read_strictly`
  (`rust/ag-ui/tests/unit_handler.rs`), the resume hook reached by a body that must get 400. The
  crate's README now says that a byte-order mark and half of a surrogate pair get 400 too, unlike in
  the other two languages.
- **J7: `root_path` was untested, and a README was late.** `test_mounted_at_agents` was seen red with
  the line taken out, 404 against 200. `rust/README.md` no longer says that wave 5 is in progress.

The second judgment, of `838e3b15`, found J1 to J3 and J5 to J7 closed and returned "needs
correction", 68.75 of 100, for one blocking finding (J9): `check-parity` refused the J5 test, which
stood in a file that ports a reference test. `b063e8e0` had already moved it, and
`scripts/ci-local.sh all` passed there. Its two minor findings:

- **J8: a bracketed `Host` that is no IPv6 address, such as `[dead]`, gave a 500.** Red:
  `test_host_is_never_a_path`, the `ValueError` of `urlsplit`. Such a host is now passed over too.
- **J10: nothing failed when a pending wave-5 gap was let through at the exit.** The J4 case now
  asserts that refusal, and was seen red with `wave5Status` taken out of it.
