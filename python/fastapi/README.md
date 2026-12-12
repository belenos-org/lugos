# lugos-fastapi (Python)

> **Status: pre-alpha, not on PyPI yet: this package installs from the repository.** Milestone M23. The FastAPI counterpart of the plugin of [`@lugos/elysia`](https://github.com/belenos-org/lugos/blob/main/typescript/packages/elysia/README.md): an `APIRouter` that serves lugos agents to AG-UI clients, with the approval queue.

**Usage tests:** [python/fastapi/tests/usage/](https://github.com/belenos-org/lugos/tree/main/python/fastapi/tests/usage), a complete offline program: plug agents into a FastAPI application, behind its own authentication. What the hooks do (start a run, record approvals, resume, conversations, durable runs) is shown by the usage tests of [`lugos-ag-ui`](https://github.com/belenos-org/lugos/tree/main/python/ag-ui/tests/usage), whose values this router takes unchanged.

## Purpose

Adds the routes of [`lugos-ag-ui`](https://github.com/belenos-org/lugos/blob/main/python/ag-ui/README.md) to a FastAPI application ([ADR 0029](https://github.com/belenos-org/lugos/blob/main/docs/decisions/0029-web-framework-plugins.md), section 2). `agui_router` can already be *mounted* in FastAPI as a plain ASGI application. Included as a router, the same routes also have:

- **FastAPI's dependencies**, such as your authentication, which run before any hook and before the request body is read;
- **the application's shutdown**: it waits for the approved runs still being served, which a mounted application never hears of;
- **a place in the OpenAPI document**.

Every answer, the stream, the order of a resume and what happens when a client leaves are those of `lugos.ag_ui`: this package holds the two routes and nothing of the protocol.

## Install

Not on PyPI yet: install it from the repository, with the lugos packages it depends on, so that they all come from the same code:

```sh
pip install lugos-fastapi@git+https://github.com/belenos-org/lugos#subdirectory=python/fastapi \
  lugos-ag-ui@git+https://github.com/belenos-org/lugos#subdirectory=python/ag-ui \
  lugos-core@git+https://github.com/belenos-org/lugos#subdirectory=python/core \
  lugos-hitl@git+https://github.com/belenos-org/lugos#subdirectory=python/hitl
```

It needs Python 3.11 or later and FastAPI 0.166.0 or later, below 1 (tested with 0.168.0). It is the only lugos package with a runtime dependency outside lugos.

## Example

An agent in a FastAPI application, offline with a scripted model from `lugos-testing`; a few lines play the ASGI server:

```python runnable
import asyncio
import json

from fastapi import Depends, FastAPI, HTTPException, Request

from lugos.ag_ui import AguiStart, AguiStartContext
from lugos.core import Budget, FinishPart, FinishReason, TextDeltaPart, define_agent
from lugos.fastapi import lugos_router
from lugos.testing import fake_model

stop = FinishPart(finish_reason=FinishReason(unified="stop"))
model = fake_model([[TextDeltaPart(delta="Opens at 8:00."), stop]])
harbour = define_agent(name="harbour", model=model, budget=Budget(max_steps=2))


def start(ctx: AguiStartContext) -> AguiStart:
    return AguiStart(input="When does the harbour open?")


async def authenticate(request: Request) -> None:
    if request.headers.get("authorization") != "Bearer demo":
        raise HTTPException(401)


app = FastAPI()
app.include_router(
    lugos_router(agents={"harbour": harbour}, start=start),
    prefix="/lugos",
    dependencies=[Depends(authenticate)],
)
# In production: uvicorn module:app, then POST /lugos/agents/harbour/runs


async def main() -> None:
    body = json.dumps({"threadId": "thread-1", "runId": "run-1", "messages": []}).encode()
    received = [{"type": "http.request", "body": body}]
    sent: list[dict[str, object]] = []

    async def receive() -> dict[str, object]:
        if received:
            return received.pop(0)
        await asyncio.Event().wait()  # the client stays connected until the answer ends
        return {"type": "http.disconnect"}

    async def send(message: dict[str, object]) -> None:
        sent.append(message)

    scope = {
        "type": "http",
        "method": "POST",
        "path": "/lugos/agents/harbour/runs",
        "query_string": b"",
        "headers": [(b"content-type", b"application/json"), (b"authorization", b"Bearer demo")],
    }
    await app(scope, receive, send)
    text = b"".join(m.get("body", b"") for m in sent[1:]).decode()
    types = [json.loads(frame[len("data: ") :])["type"] for frame in text.split("\n\n") if frame]
    assert sent[0]["status"] == 200 and types[-1] == "RUN_FINISHED"
    print(types)


asyncio.run(main())
```

## API surface

Everything public is listed in `lugos.fastapi.__all__`; the snapshot is [python/api/fastapi.pyi](https://github.com/belenos-org/lugos/blob/main/python/api/fastapi.pyi).

- `lugos_router(*, agents, start, approvals=None, activities=None, conversations=None)`: returns a FastAPI `APIRouter`. Its options are those of [`agui_router`](https://github.com/belenos-org/lugos/blob/main/python/ag-ui/README.md#api-surface), without `prefix`; a missing approvals hook or two agents with one name raise `LugosConfigError`. Its routes:
  - `POST /agents/{name}/runs` starts a run, or resumes one when the body has `resume` entries;
  - `GET /approvals`, only with `approvals`, gives the caller's pending requests as JSON.

The prefix, the dependencies and the body limit are FastAPI's own: `app.include_router(router, prefix="/lugos", dependencies=[Depends(authenticate)], max_body_size=1_000_000)`.

## Behaviour notes

- **Authentication.** A dependency guards every route and answers before any hook. With `approvals`, `actor` still names the caller of each request: read there what the dependency checked, for example the same header. The hooks receive a `lugos.core` `HttpRequest`, not FastAPI's `Request`, and its URL has no prefix.
- **A dependency may read the body**, with `request.body()` or a declared `Body()`: the run is served with the same body.
- **Graceful shutdown.** On shutdown the router waits for the runs it still serves, approved tools included, before your application's own lifespan closes, so a database that the lifespan opened is still there for them. lugos sets no limit on that wait; the server's grace period does. The wait is lost in two setups: a router included into another router *after* that one joined the application, since FastAPI merges lifespans at inclusion, and a router in a sub-application that you `mount`, which gets no lifespan.
- **When the client leaves**, a new run is aborted and a resumed run goes on to its end, as in `lugos-ag-ui`.
- **Body limit.** lugos sets none: without `max_body_size` (or a limit in the server in front), a client that passes your dependencies can send a body of any size. A larger one gets FastAPI's 413 and nothing runs.
- **Cross-site requests.** A run whose `content-type` is not `application/json` gets 415, before any hook. If you authenticate with a cookie, read the cross-site note of [`lugos-ag-ui`](https://github.com/belenos-org/lugos/blob/main/python/ag-ui/README.md#behaviour-notes).
- **FastAPI's own answers stay FastAPI's**: 404 for a path that is neither route, 405 for another method, 413, and whatever a dependency raises. An unknown agent gets lugos's 404, `Unknown agent.`
- **What FastAPI records.** lugos records nothing and configures nothing. FastAPI itself (0.168.0, checked 12 December 2026) records a span and metrics for each request, and a log record for a validation error or an unhandled exception, once your application has configured an OpenTelemetry provider; with none, nothing is recorded. The span holds the path, with the agent's name, and the query string; on these routes no span and no log record holds a message, since they declare no body for FastAPI to validate. A dependency of yours that declares one is outside that guarantee. Turn it off with `FastAPI(telemetry={"tracing": False, "metrics": False, "logs": False})`, or per request with its `exclude` function.

## Non-goals

- No server, no default provider, no network call and no telemetry of its own.
- No second implementation of the protocol: mapping, handler and approvals live in `lugos-ag-ui`.
- No business policy: who may start, answer or read is decided by your dependencies and hooks.

## Licence

CeCILL-C, as the rest of lugos ([LICENSE](https://github.com/belenos-org/lugos/blob/main/python/fastapi/LICENSE), [LICENSE.fr](https://github.com/belenos-org/lugos/blob/main/python/fastapi/LICENSE.fr)). FastAPI is MIT; of the packages it brings, `typing-extensions` is PSF-2.0 and the others are MIT, BSD-3-Clause or Apache-2.0.
