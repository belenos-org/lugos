# Changelog: lugos in Python

The `lugos-*` distributions on PyPI share one version ([versioning](../docs/versioning.md#python-and-rust)). Each section names the conformance pin the version follows and its parity counts, as [ADR 0023](../docs/decisions/0023-multi-language-release-policy.md) §2 asks; between releases the repository carries the next version's pre-release, which is not on PyPI.

## 0.2.0.dev0 (unreleased, next: 0.2.0)

The repository numbers the distributions `0.2.0.dev0`, a pre-release that is not on PyPI, so that no build of the tree passes for the registry's last release (`lugos-9tm.12`).

Follows the reference at `0cbacf6b`; 1064 of 1071 reference entries ported ([parity map](../conformance/parity/python.md)), divergences D-49 and D-53 ([compatibility](../docs/compatibility.md)).

- **Added: the protocol ports** (milestone M19, [ADR 0024](../docs/decisions/0024-python-protocol-ports.md)): `lugos-a2ui`, `lugos-ag-ui` (with its router and an ASGI application), `lugos-mcp` and `lugos-a2a`, installed from the repository until they reach PyPI.
- **Added: `lugos-fastapi`** (milestone M23, [ADR 0029](../docs/decisions/0029-web-framework-plugins.md)): `lugos_router` gives the routes of `lugos-ag-ui` as a FastAPI `APIRouter`, behind the application's dependencies, with a shutdown that waits for the runs being served. It is the only distribution that requires a third-party package, FastAPI; installed from the repository.
- **Added: images, files and tool content** (milestone M21, [ADR 0026](../docs/decisions/0026-media-ports-python-rust.md)): `lugos.core` gains `ImagePart`, `FilePart`, `Attached`, `ContentPart`, `RunInput`, `ToolContent`, `tool_content`, `is_tool_content` and `MEDIA_TOKENS`; a run, its record and the provider's bodies carry them. Python 0.1.0 refuses a record that holds them.
- **Added: time limits** (`lugos-9tm.8`): `timeout_signal` in `lugos.core`; a `signal` for `connect_mcp` and `connect_a2a` (divergence D-57); `timeout_ms` and `idle_timeout_ms` for `http_provider`, with no default limit.
- **Fixed** (`lugos-3ys`): `asyncio.timeout` or `asyncio.wait_for` around `run.result` cancelled the run's shared result task, so the `RunResult` and its usage were lost and the model's signal never fired. Until the run ends, each read of `result` now gives a new future: cancelling it aborts the run, and a later await gives the aborted `RunResult`; after the end, a read gives the settled result at once.
- **Changed** (`lugos-966`): `lugos-ag-ui` answers 415 to a run or a resume whose `content-type` is not `application/json`, as `@lugos/ag-ui` now does ([ADR 0006](../docs/decisions/0006-protocols-and-elysia.md#amendment-2026-12-12-json-only-runs-and-a-neutral-router)).
- **Added** (`lugos-xbl`): `asgi_app(serve, max_body=...)` answers 413 to a larger request body; no limit by default.
- **Fixed** (`lugos-6dg.10`): `asgi_app` put the client's `Host` in the request's URL as sent, so that a `Host` holding a path chose the agent that `agui_router` ran; a `Host` that is no host name or address, with or without a port, is now passed over for the server's address, and a target with no leading `/` gets 404.
- **Fixed** (`lugos-e8m`): `agui_router` answered 404 to every request when `prefix` had no leading slash or held characters a URL encodes; it now takes both forms, as the Elysia plugin does.
- **Changed:** every `lugos-*` requirement must start at the distribution's own version (`scripts/lib/py-metadata.ts`), so that at `0.2.0.dev0` (`>=0.2.0.dev0,<0.3`) a package never accepts the PyPI 0.1.0 of a sibling, which lacks names it imports.
- **Fixed** (`lugos-hkn`): when a process died during a tool call approved with an edited input, or when that call returned a form, the next attempt ran with the model's input. The request now shows the input the call runs with, and the retry runs with it, its integers exact. An edited input that cannot be read back refuses the resume. **Finish the upgrade before a person approves such a retry**: a process on an earlier version, given a state saved by this one, shows the edited input and still runs the original.
- **Fixed** (`lugos-8d1`): declining a form returned by a call that may already have run gave the model `denied`; it now gives `tool_outcome_unknown`, and the form's request carries `outcome_unknown` ([ADR 0008](../docs/decisions/0008-durable-runs.md#amendment-of-2026-12-12-what-the-question-about-a-retried-call-keeps)).

## 0.1.0 (8 to 10 December 2026)

Follows the reference at `91128970`; the parity map of commit `91128970`, which the release was built from, reads 815 of 819 reference entries ported. The first release: the eleven distributions of waves 1 to 3 (`lugos-core`, `lugos-testing`, `lugos-provider-http`, `lugos-tools`, `lugos-hitl`, `lugos-rag`, `lugos-evals`, `lugos-otel`, `lugos-context`, `lugos-models`, `lugos-governance`), with no SBOM in the wheels (decisions, 8 Dec, "Maintainer: no SBOM for Python 0.1.0") and no `Conformance` project URL.
