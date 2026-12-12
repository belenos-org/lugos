# ADR 0029 — Web framework plugins for Python and Rust: FastAPI and axum (M23)

- **Status:** approved (2026-12-12, by the maintainer: Q1 to Q4 of §11 as recommended; decisions, 12 Dec, "Maintainer: M23 approved"). Before that: proposed (2026-12-12, by the agent; decisions, 12 Dec, "(agent) M23 proposed"), revised the same day after an independent review (verdict revise; last section). M23 is outside the delegated approval: the maintainer approves this ADR and the [M23 specification](../context/plan.md#m23--specification) himself. He has already granted the direction, the licence exception of §3 and the order of §1 (decisions, 12 Dec, "Maintainer: FastAPI and axum as the equivalents of Elysia"). Section 11 holds the questions he answered, with Q5, Q6 and Q7, which T1, T2 and T6 raised and he approved; Q7 was amended the same day (`lugos-126`).
- **Amends:** ADR 0024 §3 ("FastAPI, Starlette and anyio never enter `uv.lock`") and its rejected alternative "FastAPI or Starlette as a dependency"; ADR 0027 §12 and its follow-up on the Rust `ag-ui` port; ADR 0001 §6 (one licence exception). They keep their text and gain a dated note in T1.

## Context

`@lugos/elysia` is a plugin: an application writes `app.use(lugos(...))` and gets the agent routes. Python has the routes (`agui_router`) and a plain ASGI application, which FastAPI can only *mount*; Rust has neither. On 10 December the maintainer kept FastAPI as a documented example, and the Rust `ag-ui` port for when a caller asks (decisions, 10 Dec, "Maintainer: the protocol ports wave", items 4 and 7). On 12 December, asked to ratify D-60 (two reference tests about the Elysia plugin with no Python counterpart), he answered that the equivalent of Elysia should be FastAPI in Python "and likewise for Rust".

Facts, measured on 12 December in throwaway prototypes outside the tree:

1. **A mount is weaker than a plugin.** A mounted application gets no `lifespan`, so it cannot wait for the approved runs it still serves ([FastAPI, Lifespan Events](https://fastapi.tiangolo.com/advanced/lifespan/), checked 11 Dec 2026; `python/ag-ui/README.md`, "Graceful shutdown"), it is absent from the OpenAPI document, and FastAPI's dependencies do not guard it. An `APIRouter` given to `include_router(prefix=..., dependencies=[Depends(auth)])` had all three: with FastAPI 0.168.0 the dependency refused with 401 before any lugos hook, the shutdown reached the router, the path was in the OpenAPI document, and the run, the 404, the 415 and the agent name `x?y` answered as `agui_router` does.
2. **FastAPI 0.168.0 brings 11 distributions:** `starlette` (BSD-3-Clause), `anyio`, `pydantic`, `pydantic-core`, `annotated-types`, `annotated-doc`, `typing-inspection`, `fastapi` (MIT), `idna` (BSD-3-Clause), `opentelemetry-api` (Apache-2.0) and `typing-extensions` (PSF-2.0), the only one outside the allow-list. `pydantic-core` is a compiled wheel.
3. **FastAPI records OpenTelemetry data by itself** (`fastapi/telemetry/`): HTTP spans, metrics and logs, on by default, through the providers the application configured; with none configured the API does nothing, and exporters are added from environment variables only with `auto_configure` or `FASTAPI_OTEL_AUTO_CONFIGURE=true`, off by default. It holds a parsed request body in memory for its own use whenever a route or a dependency declares one; no message text reached a span or a log record of a normal run.
4. **axum 0.8.9 without default features** compiles on 1.85.1 with no tokio. It adds ten crates to `rust/Cargo.lock`: `axum`, `axum-core`, `http-body`, `http-body-util`, `tower`, `tower-layer`, `tower-service` (MIT), `matchit` (MIT AND BSD-3-Clause), `mime` (MIT OR Apache-2.0) and `sync_wrapper` (Apache-2.0), all on the allow-list. `actix-web` 4.22.0 and `rocket` 0.5.4 need Rust 1.89.
5. **In axum, a client that leaves drops the response body**, observed in the prototype: the drop is the disconnect signal, with no runtime. `DefaultBodyLimit` answers 413. `Path` answers a name that is not UTF-8 with axum's own 400, and decodes `%2F`, which Elysia and Python leave encoded.
6. **A dropped Rust run stops abruptly** (`rust/core/src/runtime/run_handle.rs`): its tools see no abort, nothing is saved. lugos has no executor (ADR 0018 §7). Even an abort does not poll the running tools again: the run ends at once and they move to `RunHandle::residual()` (`run_loop.rs`), which the caller drives or drops. A run also advances only while it is polled.
7. **A FastAPI dependency may read the request body**, with `request.body()` or a declared `Body()`. An endpoint that then gave the raw ASGI channel to `asgi_app` waited for ever. And `{name}` does not match a name holding an encoded `/`, since FastAPI matches the decoded path. Both are solved in the second prototype (§2).

## Decision

### 1. Three packages, Python first

| Reference | Python | Rust |
|---|---|---|
| `@lugos/ag-ui`, and `aguiRouter` of `@lugos/elysia/router` | `lugos-ag-ui` (exists, unchanged in its API) | **`lugos-ag-ui`**, new: the mapping, the handler and the router |
| The plugin of `@lugos/elysia` | **`lugos-fastapi`**, new | **`lugos-axum`**, new |

The protocol package never depends on a web framework: only the plugin does. `lugos-fastapi` is independent of the Rust work and merges first. Rust `a2ui` stays out: the handler's `activities` hook takes any activity.

### 2. `lugos-fastapi`

- `lugos_router(*, agents, start, approvals=None, activities=None, conversations=None) -> APIRouter`, in `lugos.fastapi`. The options are those of `agui_router`; `prefix` and the body limit are FastAPI's own, on `include_router(prefix=..., max_body_size=...)`, which answers 413.
- Two routes, `POST /agents/{name:path}/runs` and, with `approvals`, `GET /approvals`, each in the OpenAPI document. The path below the prefix goes to the router whole and still encoded, so `a%2Fb` is one name and `a/b` is lugos's 404. The endpoint hands the exchange to `asgi_app(agui_router(...))`, so that refusals, the resume order, streaming and disconnects have one implementation, the tested one. It reads the body through the request FastAPI's dependencies saw, and replays it, so a dependency may read it too (fact 7).
- The router's lifespan waits for the runs it still serves, as `asgi_app` does on `lifespan.shutdown`, before the application's own lifespan closes. FastAPI merges lifespans when a router is included: a router included into another one after that one joined the application, or a mounted sub-application, is served without the wait. The README says so.
- FastAPI's own answers stay FastAPI's: 404 for a path that is neither route, 405 for another method, 413, and whatever a dependency raises. A dependency runs before any lugos hook.
- The URL a hook receives has no prefix, as under a mount today.
- The route declares no body model, so FastAPI validates none and reports none in its telemetry (FR-PLG5 checks it). A dependency of the application that declares one is the application's.

### 3. Dependencies and the licence exception

- `lugos-fastapi` requires `fastapi>=0.166.0,<1` (the version already checked by hand for M19), `lugos-ag-ui`, `lugos-core` and `lugos-hitl`. `uv.lock` gains the 11 distributions of fact 2, and no other lugos distribution requires one of them.
- `LICENCE_EXCEPTIONS` gains one row: `typing-extensions`, `PSF-2.0`, PyPI only (granted on 12 December). Any other package under PSF-2.0 still fails, and so does `typing-extensions` under another licence outside the list. `AGENTS.md` and ADR 0001 §6 name it.
- `lugos-axum` requires `axum` 0.8.9 without default features, and `tower-service` in its tests, to call the router in process; `rust/Cargo.lock` gains the ten crates of fact 4. `dependency-graph.json` allows `axum` for `lugos-axum` alone and `fastapi` for `lugos-fastapi` alone. The `http` types come through axum's re-exports: `lugos-ag-ui` keeps `lugos_core::HttpRequest` and `HttpResponse`, which closes question 10 of ADR 0024.
- **No telemetry stands.** lugos constructs no FastAPI application and configures no provider; importing `lugos.fastapi` sends nothing. The README says what FastAPI records once the application configures a provider, and how to turn it off (`FastAPI(telemetry={...})`).

### 4. The Rust `lugos-ag-ui`

- The reference's 44 entries of `ag-ui` and the 38 of `elysia` are its specification, with `conformance/fixtures/ag-ui/` (events, handler, router, the interrupted run) as the oracle: hand-written serde types, absent fields omitted.
- The handler takes a `lugos_core::HttpRequest` and resolves to a `lugos_core::HttpResponse` with a streamed body. Edges: `lugos-core`, and `lugos-hitl` for the router, as `pythonLugos` allows in Python (a `rustLugos` key).
- **The caller gives a `spawn` function**, required at construction: `tokio::spawn` in most applications. Each request's work runs in it from the start, the answers, the claim and the run included, and writes its frames to the response through an unbounded channel, as the reference pumps its stream. So a server that drops the request's future, or a client that stops reading, never leaves a claimed run behind or an approved tool half done. When the client leaves, a resumed run goes on to its end and a new run has its abort fired. Every run's remaining tool calls (`residual()`) are driven to their end too, so that they see the abort and finish. Waiting for this work at shutdown is the caller's, through what its `spawn` tracks. Dropping the run instead (fact 6) would break the reference's rule. lugos still depends on no runtime.

*Amended on 12 December (T4; decisions, 12 Dec, "(agent) M23 T4"):*

- The handler is a function of an `HttpRequest` and an `AbortSignal`. Firing the signal, like dropping the response or its body, aborts a new run and leaves a resumed one alone.
- It serves any `RunnableAgent`, whose `AguiRun` gives the events and the residual to drive after them. `AuditedAgent` (D-38) hands over no residual, so the tool calls still running when its run ends are dropped.
- A panic in the caller's code ends the spawned work: 500 before the response, a body closed with no terminal event after it, and a claimed run stays claimed until its lease expires.
- (T5; decisions, 12 Dec, "(agent) M23 T5") The router gives the handler its `resume` and `interrupts` hooks, so a resume's answers, claim and run all live in the spawned work; reading the queue writes nothing and runs in the returned future. An adapter passes the request's URL still encoded.

### 5. `lugos-axum`

- `lugos_router(options) -> Result<axum::Router, LugosError>`, to `merge` or `nest`. Two routes, over the router of `lugos-ag-ui`; the agent name is read from the request's path, not from `Path`, so that `%2F` and undecodable names answer as in the two other languages (fact 5).
- axum's own answers stay axum's: 404, 405, and 413 by `DefaultBodyLimit` (2 MB by default, the application's to change).

*Amended on 12 December (T6; decisions, 12 Dec, "(agent) M23 T6"):*

- axum gives the URI below the nested prefix, still encoded. Dropping the response's body is the disconnect signal, and reaches the handler's own body. `HEAD` on the queue is answered as its `GET`.
- A `prefix` in the options is a `config_invalid` error: `nest` gives one.

### 6. D-60 and the parity maps

The two entries D-60 covers are ported: the comparison with the plugin compares `agui_router` with `lugos_router` under FastAPI, and the import check proves that `lugos.ag_ui` never imports `fastapi`. D-60 is closed when T3 merges; it was never ratified. In Rust the same two entries compare with `lugos-axum`. Both maps count `ag-ui` and `elysia` entries; Rust's two `out-of-scope` rows become one row per reference file, and `a2ui`'s stays.

### 7. Oracles

`conformance/fixtures/ag-ui/router.json`, recorded from the reference's plugin, replayed through FastAPI and through axum; the vendored AG-UI schema on every stream; an approval interrupted by the reference and resumed in Rust. A real server (uvicorn; axum's `serve` under tokio) is checked by hand outside the gates, in a scratch environment, and recorded with its versions, as M19 did: neither enters a lockfile.

### 8. Sizes

| Package | Basis | Target / tripwire |
|---|---|---|
| `lugos-fastapi` | prototype about 60 lines without types, options and refusals | 250 / 200 |
| Rust `lugos-ag-ui` | Python's 1,390 counted lines less its ASGI module, at the ports' median ratio 1.30: about 1,600 | 2,100 / 1,900 |
| `lugos-axum` | prototype about 40 lines, plus the body adapter and the path reader | 350 / 280 |

### 9. Gates and the reference window

The reference does not change. Adding a distribution and two crates touches gate tests that the pin freezes, in two ways. The list comes from reading them; T1's throwaway plant confirms it, and a test outside it stops T1 for a decision.

- **A name is added to a list:** `python-test`, `rust-test`, `size-languages`, `size-rust`, `readme-languages`, `readme-rust`, `rust-workspace`, `sbom-ports`, `deps-languages`, `usage-languages`.
- **A rule changes,** which the maintainer approves by name (Q4):

| Pinned test | Today | With M23 |
|---|---|---|
| `deps-python-edges` | `uv.lock` holds the three development tools only | and the 11 distributions of fact 2, required by `lugos-fastapi` alone |
| `licences-rust` | the exception table holds one row | two rows, the second `typing-extensions`, PyPI |
| `m19-evidence`, `m22-evidence`, `parity-rust-wave4` | Rust's out-of-scope rows are `a2ui`, `ag-ui` and `elysia` | `a2ui` only, once M23 has rewritten the two others |
| `parity`, `parity-wave3` | their planted row is Rust's `packages/ag-ui` | Rust's `packages/a2ui` |
| `m18-evidence` | a package outside `WAVE_4` counts as wave 3 | `fastapi` and `axum` are wave 5 |
| `m21-evidence` | Python's sizes equal ADR 0026 §11's exactly | a later milestone's key is allowed, as it already is for Rust |

Three unpinned scripts gain a rule, each with its failing plant: `deps-python.ts` refuses a third-party import the graph does not list (it reads only `lugos.*` today); `py-pack.ts` accepts the requirements the graph lists and installs them offline from wheels that `install` fetched; `parity.ts` gains wave 5. The pin moves as data at exit.

**T1's plant** (12 December: the three packages as placeholders, in a scratch worktree, then every stage). It confirmed the counts of facts 2 and 4 and the offline pack stage, and turned red every test above but `deps-languages`, which needs no change. It also turned red tests and rules this section does not name, so T1 stopped until he approved them (Q5):

| Test | What has to change |
|---|---|
| `licences-languages` | the locked and installed distributions gain FastAPI's 11 and `lugos-fastapi` |
| `release-set` | the member counts, 15 and 13, gain one and two |
| `parity-wave4` | Rust's rows of `ag-ui` and `elysia`, as in `parity-rust-wave4` |
| `m19-evidence` | `fastapi` is not one of Python's wave-4 packages, as in `m18-evidence` |
| `m21-evidence` (FR-PMD15) | a `pending` gap of a Rust wave-5 row is M23's until it is in exit, and its usage share is not read before; M22 did the same for wave 4 |
| `m22-evidence` | a planted case builds its lock from the base fixture instead of the real `Cargo.lock`; the rule does not change |
| `python/otel/tests/conformance/test_otel_fixtures.py` (FR-LANG33, not pinned) | "no OpenTelemetry package is in `uv.lock`" becomes "`lugos-otel` requires none": FastAPI brings `opentelemetry-api` |

With these changes in the plant, no gate test stayed red but those that read documents each package brings (READMEs, changelog, release list).

### 10. Publication

None in M23. Each README uses its language's existing wording for a package that is not on the registry yet. The names `lugos-fastapi` and `lugos-axum` are not reserved.

### 11. Questions, each answered as recommended

- **Q1.** M23 as specified: §1, and Rust `a2ui` staying out.
- **Q2.** The required `spawn` function of the Rust handler (§4).
- **Q3.** The sizes of §8.
- **Q4.** The rule changes of §9's table.
- **Q5** (raised by T1, approved the same day; decisions, 12 Dec, "Maintainer: M23 Q5 approved"). The changes of the second table of §9; and FR-PLG1's test stays in `m23-evidence.test.ts`, where it is, since `licences.test.ts` is pinned.
- **Q6** (raised by T2, approved the same day; decisions, 12 Dec, "Maintainer: M23 Q6 approved"). `py-check` runs `pyright --verifytypes` on each distribution and refuses a public function whose types are partially unknown. `lugos_router` returns FastAPI's `APIRouter`, and pyright finds 128 symbols without a complete type behind it, in FastAPI and the packages it brings; no honest annotation of ours avoids it. *Approved:* for a distribution whose graph entry lists a third-party package under `python` (today `fastapi` alone), `--ignoreexternal` is added, which judges only the distribution's own symbols; the fifteen other distributions are checked as before. Measured on a planted package with that option: an unannotated parameter, a partially unknown return type and an unannotated method of a class derived from `APIRouter` are still reported, and a function returning `APIRouter` passes. It also cuts that check from 106 s to 9 s in the pinned image. The planted test is in `scripts/test/python-tools.check.ts`.
- **Q7** (raised by T6, approved the same day; decisions, 12 Dec, "Maintainer: M23 Q7 approved"). `check-deps` read every Rust name `lugos_*` as a crate, so `lugos_router` (§5) counted as an edge to `@lugos/router`, which does not exist. ~~*Approved:* the name is accepted in the crate whose own `src/` declares it as a `pub fn`, when no package of `dependency-graph.json` has that name. A use from another crate, a private function and a function named as a package still fail; the planted test is `scripts/test/deps-rust-functions.test.ts`, and the pinned tests of the rule pass unchanged.~~ A real dependency is also read from `Cargo.toml`, whose rule does not change.

  *Amended on 12 December (`lugos-126`; decisions, 12 Dec, "Maintainer: M23 Q7's exception replaced by a detector"):* the exception is gone. The rule was never broken, its detector was wrong: it took a name for a crate by its prefix. `check-deps` now reads a `lugos_*` name as a crate only where Rust does, first in a path or in a `use` tree, or after `extern crate`, so a function, a macro, a type or a variable may bear such a name in any crate. It also refuses what the exception let through: a foreign crate `lugos-router`, declared in an inline `dependencies` table the manifest reader does not see, and used by `lugos-axum`. A local module named `lugos_*` at the start of a path is still taken for a crate; the tree has none, and telling them apart needs the compiler. `deps-rust.test.ts` and `deps-rust-layers.test.ts` pass unchanged; `deps-rust-functions.test.ts` changes through the pin window.

## Consequences

- Python and Rust applications plug the agents in as Elysia applications do, with the framework's own authentication and, in Python, a clean shutdown.
- lugos follows FastAPI's and axum's releases: FastAPI published five minor versions between 18 November and 11 December 2026 without a 1.0. The lock holds one version, and the range allows the next ones untested.
- `uv.lock` holds its first third-party runtime packages, and its first compiled one.

## Alternatives rejected

- **An extra, `lugos-ag-ui[fastapi]`, or a cargo feature:** one package fewer, but a module that fails to import without the extra, and the framework in the protocol package's metadata.
- **Starlette alone:** fewer packages, but no `include_router`, no OpenAPI and no `Depends`, which is what the plugin adds over the mount; `typing-extensions` is still there before Python 3.13.
- **Writing the routes again as native endpoints:** a second implementation of the resume order and the refusals, to keep equal by hand.
- **`actix-web`, `rocket`:** Rust 1.89 (fact 4); `actix-web` also requires tokio and licences outside the list ([study](../context/study-protocol-ports.md) §4.3).
- **A `max_body` option in `lugos_router`:** FastAPI's `max_body_size` does it.
- **Ratifying D-60:** it records a gap that the plugin closes.

## Independent review of the proposal (12 December)

Verdict: revise. It confirmed the licences, the crates, the dependency order, the shutdown, the disconnect and axum's behaviour by running them. Applied: a dependency that reads the body made the request hang, and an agent name holding `%2F` was not routed (fact 7, §2, both fixes run in a second prototype); in Rust, an abort alone does not reach the running tools, and spawning only when the client leaves is too late (fact 6, §4); the window needed rule changes, not names only (§9). Also: the offline pack stage, the missing import check, the telemetry fact, the two setups where the shutdown wait is lost, `tower-service`, and `max_body` removed.
