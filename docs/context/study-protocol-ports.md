# Study: Python and Rust ports of the protocol packages (`lugos-lpi.1`)

Date: 10 December 2026. Source: `main` at `bd6e9862`. Registries and upstream repositories were read on 10 December 2026. This study is read-only: it proposes, and decides nothing. Every port still needs its specification, its ADR and the maintainer's approval of any new dependency (AGENTS.md, "Ask before acting"; ADR 0018, "Out of M15").

**Request** (maintainer, 10 Dec, translated from French): bring the Python and Rust SDKs to the feature set of the TypeScript packages `mcp`, `a2a`, `a2ui` and `elysia`, with FastAPI and a Rust framework in place of Elysia, and find out whether A2UI is worth porting to a backend language. `ag-ui` belongs to the same scope, because `elysia` is a layer over it.

## 1. Summary

| Package | Python | Rust | Third-party runtime dependency | Main open point |
|---|---|---|---|---|
| `a2ui` | Port: useful | Port only when a caller asks | None | None: the cheapest port |
| `ag-ui` | Port, with hand-written types | Port, with hand-written serde types | None (Rust: `http` types optional) | Neutral request type |
| web adapter (`elysia`) | A neutral router and a stdlib ASGI app. FastAPI mounts it | A neutral router. An optional `axum` layer, `default-features = false` | Rust: `axum` without tokio (27 crates) | Python test framework licence (PSF-2.0) |
| `mcp` | A direct client written on the wire | A direct client written on the wire | None | Maintaining a hand-written client against each MCP revision |
| `a2a` | A direct client written on the wire | A direct client written on the wire | None | Rust: where `HttpTransport` lives |

In every language and for every protocol, the official SDKs break at least one written rule:

- Python allows no runtime dependency ([python/AGENTS.md](../../python/AGENTS.md) line 22).
- Rust allows no async runtime: `tokio`, `hyper`, `reqwest` and `ureq` are refused (`scripts/lib/licences-rust.ts`, `DENIED_CRATES`).
- The Rust toolchain is pinned at 1.85.1.
- Only the licences on the allow-list are accepted.

The recommendation is therefore the route that needs no new runtime dependency: write each protocol directly, over the HTTP transport the caller already supplies. The one exception is the optional `axum` layer.

## 2. Dependency graph and order

From the imports and `package.json` of each package, checked against `dependency-graph.json`:

| Package | lugos runtime edges | Third-party (TS) | Test edges |
|---|---|---|---|
| `a2ui` | core | none | tools, testing |
| `ag-ui` | core | `@ag-ui/core` 1.0.5 (types, `EventType`, `PROTOCOL_VERSION`) | testing |
| `elysia` | core, hitl, ag-ui | peer `elysia` `>=1.4.32 <2` | testing |
| `mcp` | core, hitl | `@modelcontextprotocol/client` 2.4.0 | testing |
| `a2a` | core | `@a2a-js/sdk` 1.3.0 | testing, hitl |

- `core`, `hitl`, `tools` and `testing` already exist in both languages.
- `a2ui` does not import `ag-ui`. `a2uiActivity` returns a plain shape that `ag-ui` relays (ADR 0006 §6). So `a2ui` need not wait for `ag-ui`.
- The only dependency inside the scope is `elysia` on `ag-ui`.

Proposed order, as two independent tracks:

- **Interface track:** `a2ui` (pure, the smallest), then `ag-ui`, then the web adapter.
- **Client track:** `mcp` (it reuses `hitl`, and an official conformance suite exists), then `a2a`.

## 3. Cost

`TS lines`: non-test code lines counted by `countCodeLines`. `tests`: `spec-suite.json` counts. `commits`: since creation. The port estimates apply the ratios measured on M15 and M18 (Python ×1.04 to ×1.46, Rust ×1.41 to ×2.71). For the protocol clients, they add the work the TS SDKs do today; those figures are inferences.

| Package | TS lines (target) | tests (files) | commits, last | Python estimate | Rust estimate |
|---|---|---|---|---|---|
| `a2ui` | 400 (400) | 14 (6) | 17, 7 Dec | ~500 | ~700 |
| `ag-ui` | 594 (600) | 41 (17) | 23, 8 Dec | ~750 | ~1,000 |
| `elysia` | 341 (400) | 31 (16) | 30, 7 Dec | ~430 | ~600 |
| `mcp` | 383 (400) | 27 (17) | 25, 7 Dec | ~800 to 1,000 | ~800 to 1,000 |
| `a2a` | 317 (350) | 28 (17) | 19, 7 Dec | ~550 to 650 | ~700 to 900 |

Each port touches the files that the AGENTS.md rule "change the code, not the gate" protects, so each change to them is a design decision made in the ADR:

- `dependency-graph.json`;
- the size targets and tripwires (`scripts/lib/size-languages.ts`);
- `PY_COVERED` and `RS_COVERED`;
- the parity maps and `conformance/guarded.json`;
- `conformance/divergences.md`;
- the API snapshots (`python/api/`, `rust/api/`);
- the fault catalogues;
- the `plan.md` criteria tables.

M15 and M18 followed this pattern: one `plan.md` section, one ADR (0018, 0021), and one Beads epic. The epic's tasks were the window and the gates, the shared fixtures, one task per package per language, interop, the READMEs, the exit and an independent judgment.

Upkeep: these five packages changed 17 to 30 times since they were created, and 1 to 3 times in `src` since 5 December. MCP is the protocol whose specification moves fastest (`rmcp` releases every week).

## 4. Per package

### 4.1 `a2ui`: useful, and not a front-end package

- **All four public functions run next to the agent.** None of them renders anything (`src/index.ts:5-10`, ADR 0006 §6):
  - `readCatalog` reads the application's closed catalogue;
  - `checkMessages` returns the errors and never throws;
  - `a2uiPayload` is a tool's output schema: an invalid surface goes back to the model as `output_invalid`, so the model can repair it;
  - `a2uiActivity` turns a valid result into an AG-UI activity snapshot.
- **The validator is hand-written** and needs no dependency: a closed JSON Schema subset plus the integrity rules (one root, unique UAX #31 ids, no cycle, allowed parents and children).
- **The port fits existing seams.** In Python, `define_tool(output: Validator)` (`python/core/src/lugos/core/_ports/tool.py:20-45`). In Rust, `ToolDefinition.output: Option<ToolValidator>` (`rust/tools/src/domain/schema.rs:14`). For identifiers, Rust has `regex` with `\p{XID_Start}`, already approved. Python has `str.isidentifier()`, which is close but must be checked against UAX #31.
- **Upstream** (read 10 Dec):
  - A2UI 1.0 has been stable since November 2026 (`github.com/a2ui-project/a2ui`, Apache-2.0).
  - Google publishes Python agent libraries: `a2ui-agent-sdk` 0.13.0 and `a2ui-adk` 0.4.0. Their dependencies include pydantic, jsonschema and antlr4.
  - Rust has only community crates.
  - Most server-side A2UI users write their agents in Python.
- **Verdict:** a Python port is worth it, because Python agents serving a web interface get closed-catalogue validation and model repair with no dependency. A Rust port can wait until a caller asks for one.
- **Oracle:** the official language-neutral vectors `conformance/core/validator_v1_0.yaml`, about 50 cases. Only the subset that fits a closed catalogue without `functions` applies (to measure). The official JSON schemas, under a generic validator used as a test tool, check only the shape of the messages: ADR 0006 line 23 shows that a generic validator misses the integrity rules.

### 4.2 `ag-ui`: port with hand-written types

- **Almost all of it is runtime-neutral:**
  - `aguiEvents` is a pure fold (`mapping.ts:269-296`);
  - interrupts become `RUN_FINISHED` with an outcome;
  - each SSE frame is `data: <json>\n\n` (`framing.ts:8`);
  - the body check is hand-written (`input.ts:55-71`).
- **Three points depend on the host**, all in `handler.ts:194-249`: reading the request, cancelling, and streaming the body.
- **Python:**
  - `ag-ui-protocol` 1.0.0 (MIT) requires pydantic, which brings `typing-extensions` under PSF-2.0, a licence outside the allow-list.
  - Hand-written types are cheap, since TypeScript already validates the body by hand.
  - `python/core` uses asyncio directly (`run_handle.py`).
- **Rust:**
  - `ag-ui-core` 0.1.0 (August 2025) predates AG-UI 1.0: it has no `Interrupt`.
  - The crate named `ag-ui` 1.0.0 is a third party's fork.
  - Use hand-written serde types (`serde` and `serde_json` are already approved).
- **Neutral handler.** It takes a neutral request (method, headers, body bytes, cancel signal) and returns a status, headers and an async byte stream. Optionally, the `http`, `http-body`, `bytes` and `tower-service` crates (6 crates, MIT or MIT/Apache, no tokio) would make that request and response the standard types. Those crates need the maintainer's approval.

### 4.3 The web adapter, in place of `elysia`

- **About 90 % of `@lugos/elysia` is framework-neutral.** Only `plugin.ts:255-269` depends on Elysia: the two routes `POST {prefix}/agents/:name/runs` and `GET /approvals`. The rest can be ported as is:
  - the approvals policy (`actor`, `canAnswer`, `onRefusal`, desk);
  - the 400/403/404/409 refusals;
  - the resume plan (`resume.ts:39-155`, over `hitl`).
- **Python.** A neutral router and a pure ASGI application in stdlib asyncio, with no dependency. FastAPI and Starlette mount it with `app.mount()`. The source code imports no framework.
  - Constraint: FastAPI, Starlette and anyio require `typing-extensions` (PSF-2.0) on 3.11 to 3.14, and `check-licences` also reads the dev group (`scripts/lib/licences-python.ts:5`).
  - A FastAPI usage test therefore needs either a PSF-2.0 exception for the dev group alone, or tests through a hand-written ASGI driver with the FastAPI mount kept as a documented example.
  - Litestar is too heavy.
- **Rust:**
  - `axum` with `default-features = false`: 27 crates, no tokio, all on the allow-list (`unicode-ident` falls under the existing exception). The caller brings tokio and hyper, so lugos stays runtime-neutral. It would be an opt-in crate or feature.
  - `axum` with its default features pulls in tokio, which is refused.
  - `actix-web` pulls in tokio, 18 crates under Unicode-3.0 and `foldhash` under Zlib: excluded.
- **Oracle:** `@ag-ui/client` 1.0.5, already the TypeScript test oracle (ADR 0006 line 49).
  - The Python and Rust ports write SSE byte fixtures. A TypeScript test replays them through a fake `fetch`.
  - The same frames are checked against `spec/1.0/schema.json`, vendored as test data (MIT).
  - `sdks/fixtures/null-omission.json` checks that an absent field is not written as `null`.
  - The AG-UI repository has no conformance suite for producers. Its `spec/1.0/conformance/streams` are client-side fixtures.

### 4.4 `mcp`: a direct client

- **The reference is a client only**, pinned to protocol 2026-07-28 with no fallback (`connect.ts:66`). Its features:
  - it lists tools once;
  - it maps annotations to effects only when the caller trusts the server;
  - each `input_required` question becomes an interrupt that a resume answers, checked again and with `requestState` echoed;
  - it refuses reserved `_meta` keys;
  - it never rewrites a name;
  - JSON-RPC ids get a per-connection prefix (`distinct-ids.ts`).
  
  About 470 of its lines are logic that can be ported. It needs `core` and `hitl`: the elicitation check already exists in `python/hitl` and `rust/hitl`.
- **Python SDK `mcp` 2.3.0** (MIT, 2 Oct 2026) supports 2026-07-28 and `input_required`. But:
  - it brings 28 packages (starlette, uvicorn, opentelemetry-api, cryptography, pydantic-core and others);
  - two licences fall outside the allow-list (cffi MIT-0, typing-extensions PSF-2.0);
  - `import mcp` loads the server modules.
- **Rust SDK `rmcp` 3.13.0** (Apache-2.0, 9 Dec 2026) needs Rust 1.88 against the pinned 1.85.1, requires tokio (`tokio::spawn`), and brings 86 crates, 18 of them under Unicode-3.0.
- **The direct route**, on top of that logic, needs:
  - JSON-RPC;
  - the stateless lifecycle (`server/discover`, protocol data in `_meta`);
  - the headers `MCP-Protocol-Version`, `Mcp-Method`, `Mcp-Name` and `Mcp-Param-*`;
  - pagination;
  - JSON or SSE bodies;
  - the error mapping.
  
  ADR 0010 estimated it at about 500 TypeScript lines.
- **Transport:**
  - Python's `HttpTransport` is in `lugos.core` (`_ports/http.py:36`), so no new edge is needed.
  - Rust's is in `lugos-provider-http` (`transport/http.rs:49`), so either a new edge or a move to `core`.
  - The SSE parser is private to `provider-http` in both languages.
- **Oracle:** the official suite `@modelcontextprotocol/conformance` (MIT), in client mode, run against a small driver program per language. Seven scenarios apply, the ones the reference already ports; the `auth/*` scenarios do not apply. Adding it needs a yes (ADR 0010 §8).
  - Without it: the scenario checks become a shared fixture, replayed through a fake `HttpTransport`.
  - A resume test across languages checks that an interrupt's state is the same canonical JSON.

### 4.5 `a2a`: a direct client

- **The reference** is a client only, for A2A 1.0 over JSON-RPC:
  - it reads the card once;
  - each tool call sends one blocking `SendMessage`, the only RPC used;
  - `INPUT_REQUIRED` becomes an interrupt with a one-field form;
  - it checks the endpoint's origin, follows no redirect, and refuses the reserved headers.
  
  It uses the SDK only for card resolution, the JSON-RPC envelope and the codecs, which come to about 150 to 250 lines to write (inference).
- **Python SDK `a2a-sdk` 1.4.1** (Apache-2.0, 8 Dec 2026) has a core of 35 distributions: google-api-core, protobuf, httpx, cryptography and others. Three licences fall outside the allow-list (certifi MPL-2.0, cffi MIT-0, typing-extensions PSF-2.0). Without an injected client, it creates its own `httpx.AsyncClient`, an implicit network path. Not viable.
- **Rust:**
  - The official SDK `a2aproject/a2a-rs` (Apache-2.0, crates `a2a-lf` 0.4.3 and `a2a-client-lf` 0.3.0) always brings tokio, reqwest and tonic.
  - The types-only crate (`a2a-lf`) adds about four crates for little gain.
  - Community crates (`a2a-rs` 0.11.0 and others) bring no advantage.
- **Oracle:**
  - `a2a-tck` checks servers; its few client requirements are already ported by ADR 0011.
  - The client cases of `a2a-itk` (ACTS `CLIENT-PARSE-*`) are still drafts.
  - So the oracle is a set of wire fixtures recorded once from the reference against the official JavaScript server, replayed in Python and Rust.
  - Optionally, a manual run against an official ITK agent, which needs a yes.

## 5. Recommendation

1. **Record the request as the trigger** that brings `lugos-lpi` back (its "Trigger to un-defer"), and plan one wave as M18 did: one ADR, one `plan.md` section, one Beads epic.
2. **Order:**
   - first `a2ui` in Python, then `ag-ui` and the web adapter in Python;
   - `mcp`, then `a2a`, in Python and Rust;
   - `ag-ui`, the adapter and `a2ui` in Rust after that, or when a caller asks for them.
3. **No new runtime dependency in the protocol packages.** The only one to approve is the optional `axum` layer without default features, and possibly the `http`/`http-body`/`bytes`/`tower-service` types.
4. **For each port, an oracle independent of the code under test:**
   - A2UI: the official vectors plus a generic validator for the shape;
   - AG-UI: `@ag-ui/client` and `schema.json` over SSE fixtures written by the ports;
   - MCP: the official conformance suite, or its scenarios turned into fixtures;
   - A2A: fixtures recorded against the official JavaScript server;
   - plus a resume across languages for each protocol that interrupts.
5. **Do not port** a package that has no caller and that costs more than it brings. Rust `a2ui` and Rust `ag-ui` are the first candidates for that.

## 6. Questions for the maintainer

**Answered on 10 December.** The maintainer accepted the twelve proposals of the grill: see the decisions.md row "Maintainer: the protocol ports wave". In short: M19, Python first, protocol clients written on the wire, no licence exception, no new distribution. Question 3 below waits for the Rust wave.

1. MCP and A2A: do you accept hand-written clients, which lugos must keep up with each new protocol revision? The alternative, the official SDKs, reverses three written rules.
2. FastAPI: in Python tests, a PSF-2.0 exception for the dev group alone (`typing-extensions`), or tests through a hand-written ASGI driver, with the FastAPI mount kept as an example?
3. Rust web: an optional `axum` crate without default features (27 crates, allow-list licences)? And the `http`, `http-body`, `bytes` and `tower-service` types in the neutral handler, or lugos's own types?
4. Rust `HttpTransport`: a new edge from `mcp` and `a2a` to `lugos-provider-http`, or a move of the trait to `lugos-core` (an API snapshot change)?
5. Scope of the first wave: Python only, or Python and Rust together?
6. The MCP conformance harness (`@modelcontextprotocol/conformance`, a prerelease with about 114 packages) as a dev dependency in a gated stage, as ADR 0010 §8 asks?

## 7. Probes run on 10 December

- **Rust cancellation.** Dropping a `RunHandle` drops the run and its tool calls, because lugos spawns nothing (`rust/core/src/runtime/run_handle.rs:31-43,75-91`). That drop is abrupt:
  - tools never see their abort signal;
  - no final event is emitted and no checkpoint is saved;
  - work a tool handed to its own executor keeps running.
  
  TypeScript detaches a resumed run (`ag-ui/src/runtime/handler.ts:189-191`), so that a tool approved by a human is never left half done. A Rust handler would have to hand a resumed run to the caller's executor. Cancelling a new run when the client leaves matches TypeScript.
- **Redirects.**
  - Python's stdlib transport uses `http.client` and never follows a redirect: a 3xx becomes a `ProviderError` (`python/provider-http/.../_transport/stdlib.py:17,86-103`, `http.py:81-91`).
  - The Rust `ureq` transport sets `max_redirects(0)`.
  - TypeScript `provider-http` sets no `redirect` option, so `fetch` follows redirects by default. This is a cross-language divergence, not executed and not recorded in `divergences.md`: follow-up `lugos-lpi.2`.
- **Identifiers.** The TypeScript rule `/^[\p{XID_Start}_][\p{XID_Continue}]*$/u` (`a2ui/src/domain/json.ts:12`) and `str.isidentifier()` apply the same definition, and neither normalises to NFKC. The difference is the Unicode version alone. Python 3.14 (Unicode 16) refuses about 4,650 code points that Node 22 and Bun 1.3 (Unicode 17) accept, all unassigned in Unicode 16. Each Python version from 3.11 carries its own Unicode version. Checked with scripts run under `python3 -I`, `node` and `bun`.
- **A2UI vectors.** `validator_v1_0.yaml` holds 50 cases:
  - 40 use the basic catalogue;
  - 2 declare `functions`;
  - 6 use a closed catalogue, but all send `createSurface` followed by `updateComponents`, while lugos accepts a single `createSurface`.
  
  Once the components are folded into `createSurface`, 5 cases and the first step of a sixth can be used, through a mapping of the suite's error format. So the official vectors are a thin oracle. Most of the A2UI check must rest on fixtures generated from the TypeScript `checkMessages`.
- **MCP scenarios.** The 7 applicable scenarios are language-neutral. The harness appends the server URL to the client's command and sets `MCP_CONFORMANCE_SCENARIO`. Only the harness itself needs Node (`npx @modelcontextprotocol/conformance`, a prerelease). One point is not checked: whether `tools_call` needs a scripted model in a non-TypeScript driver.
