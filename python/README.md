# lugos in Python

> **Status: pre-alpha.** Version 0.1.0 is on PyPI; `lugos-fastapi` and the wave-4 packages are not published yet. Milestones M15 (waves 1 and 2), M18 (wave 3), M19 (wave 4) and M23 (`lugos-fastapi`). A hand-written, idiomatic Python implementation of lugos ([ADR 0018](../docs/decisions/0018-multi-language-ports.md)). The TypeScript packages under [typescript/packages/](../typescript/packages) are the reference: their tests at the spec pin are this implementation's specification, counted by the [parity map](../conformance/parity/python.md).

## Packages

| Package | Import | Purpose |
|---|---|---|
| [lugos-core](core/README.md) | `lugos.core` | The agent loop, its events, ports and JSON forms |
| [lugos-testing](testing/README.md) | `lugos.testing` | Scripted models, fixed clocks, no network, cassettes, port contracts, canonical JSON, a hash embedder and a memory vector port |
| [lugos-provider-http](provider-http/README.md) | `lugos.provider_http` | HTTP inference endpoints in three wire formats, embeddings and transcription |
| [lugos-tools](tools/README.md) | `lugos.tools` | Tools from a schema, retries, a todo list, subagents |
| [lugos-evals](evals/README.md) | `lugos.evals` | Golden-set datasets and reports, thresholds, comparisons, feedback records, built-in scorers (wave 2) |
| [lugos-hitl](hitl/README.md) | `lugos.hitl` | Approval requests, questions to the user, durable runs and their task status (wave 2) |
| [lugos-rag](rag/README.md) | `lugos.rag` | Retrieval behind a mandatory filter, abstention, grounded citations, Markdown chunking and indexing (wave 2) |
| [lugos-otel](otel/README.md) | `lugos.otel` | Spans and metrics of the GenAI semantic conventions for agent runs, the evaluation event and trace propagation, through the caller's tracer and meter (wave 2) |
| [lugos-context](context/README.md) | `lugos.context` | Compaction, tool selection and redaction of model requests, as middleware on the `prepare_model` hook (wave 3) |
| [lugos-models](models/README.md) | `lugos.models` | Fall back, route, cache and rate-limit model calls, and cache a prompt source (wave 3) |
| [lugos-governance](governance/README.md) | `lugos.governance` | Scoped views of managed stores, erasure by subject, audit wrappers of stores, desks and agents, and encrypting stores (wave 3) |
| [lugos-a2ui](a2ui/README.md) | `lugos.a2ui` | A2UI v1.0 surfaces from tool results, checked against the application's closed catalogue (wave 4) |
| [lugos-ag-ui](ag-ui/README.md) | `lugos.ag_ui` | Serve an agent to AG-UI clients: the AG-UI 1.0 mapping, the handler and its Server-Sent Events stream, the router and an ASGI application (wave 4) |
| [lugos-mcp](mcp/README.md) | `lugos.mcp` | The tools of an MCP 2026-07-28 server as lugos tools, its questions as interrupts (wave 4) |
| [lugos-a2a](a2a/README.md) | `lugos.a2a` | A remote A2A 1.0 agent as one tool over JSON-RPC, its questions as interrupts (wave 4) |
| [lugos-fastapi](fastapi/README.md) | `lugos.fastapi` | The agent routes and the approval queue as a FastAPI router, behind the application's dependencies and its shutdown (M23) |

Wave 1 is `core`, `testing`, `provider-http` and `tools`; wave 2 added `hitl`, `rag`, `evals`, `otel` and the rest of `testing`; wave 3 (M18, [ADR 0021](../docs/decisions/0021-models-context-governance-ports.md)) adds `context`, `models` and `governance`; wave 4 (M19, [ADR 0024](../docs/decisions/0024-python-protocol-ports.md)) adds the protocol packages `a2ui`, `ag-ui`, `mcp` and `a2a`; the reference's `elysia` plugin is ported inside `ag-ui`, as its router, and M23 ([ADR 0029](../docs/decisions/0029-web-framework-plugins.md)) adds its plugin, `fastapi`.

## Install

The eleven wave 1 to 3 packages are on PyPI as `lugos-<name>`, version 0.1.0; `fastapi` and the wave-4 packages are not published yet (`a2ui`, `ag-ui`, `mcp` and `a2a`): each one's README installs it from this repository, with the lugos packages it depends on. Each needs Python 3.11 or later; only `lugos-fastapi` has a runtime dependency outside lugos, FastAPI.

```sh
pip install lugos-core lugos-provider-http lugos-tools
```

In this repository, `scripts/ci-local.sh install` builds `python/.venv` (3.11) and `python/.venv-3.14` from `python/uv.lock`, with every package installed editable.

## Example

```python runnable
import asyncio

from lugos.core import Budget, FinishPart, FinishReason, TextDeltaPart, define_agent, event_to_json
from lugos.testing import fake_model

agent = define_agent(
    name="hello",
    model=fake_model(
        [[TextDeltaPart(delta="Hello."), FinishPart(finish_reason=FinishReason(unified="stop"))]]
    ),
    budget=Budget(max_steps=1),
)


async def main() -> None:
    run = agent.run("Hi")
    async for event in run:
        print(event_to_json(event)["type"])  # the reference's JSON form of each event
    assert (await run.result).output == "Hello."


asyncio.run(main())
```

## What holds across languages

- **The same JSON.** Events, states, run records and cassettes have the reference's JSON forms, compared in canonical form (RFC 8785) against the fixtures under [conformance/](../conformance). A durable run interrupted, killed or aborted in Python resumes in TypeScript, and the other way round (`scripts/ci-local.sh interop`); a run the reference interrupted on an MCP or A2A question, or on an approval through the AG-UI router, resumes in Python to the reference's events and requests.
- **Images and files.** A run input may hold image parts and PDF file parts, inline as base64 or by an `https:` URL that the provider's server fetches (lugos never does), and a tool may return them as tool content (`tool_content`), with the reference's rules, refusals and JSON forms ([`lugos-core`](core/README.md#images-and-files), [`lugos-provider-http`](provider-http/README.md#images-and-files), [ADR 0026](../docs/decisions/0026-media-ports-python-rust.md)). A record holding them resumes in the three languages from this repository's code; the published 0.1.0 predates this port and refuses it ([compatibility](../docs/compatibility.md)).
- **The same promises.** No default provider, model or endpoint; no runtime dependency but FastAPI for `lugos-fastapi`; no telemetry of lugos's own; no network module outside `stdlib_transport()`, which opens a connection only for a model call to the base URL the caller gave.
- **Differences are recorded.** Where Python cannot or should not follow the reference, the difference is a divergence with its reason and decision ([conformance/divergences.md](../conformance/divergences.md)).

## Commands

`scripts/ci-local.sh py-check` runs ruff, pyright strict, `pyright --verifytypes` and the API snapshots ([python/api/](api)); `py-test` and `py-test-latest` run every package's `unittest` suite on 3.11 (with coverage) and on 3.14, and the README blocks tagged `python runnable`; `py-pack` builds the wheels offline and runs the usage tests against them. [python/AGENTS.md](AGENTS.md) holds the rules for contributors.

## Non-goals

- Not a binding: each language implementation is written by hand, in its own idioms.
- No server. `lugos.ag_ui` serves agents as a plain ASGI application, which any ASGI server runs, with no dependency on a web framework; only `lugos.fastapi` depends on one. The protocol clients `lugos.mcp` and `lugos.a2a` write their wire over the caller's `HttpTransport`, without an SDK, and follow no redirect ([D-50, D-51](../conformance/divergences.md)).
- No cipher of its own: `lugos.governance`'s `encrypted` takes the application's AES-256-GCM through an AEAD factory (ADR 0021, section 6).

## Licence

CeCILL-C, as the rest of lugos.
