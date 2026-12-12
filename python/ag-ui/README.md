# lugos-ag-ui (Python)

> **Status: pre-alpha, not on PyPI yet: this package installs from the repository.** Milestone M19, wave 4. The Python implementation of [`@lugos/ag-ui`](https://github.com/belenos-org/lugos/blob/main/typescript/packages/ag-ui/README.md) and of [`@lugos/elysia`](https://github.com/belenos-org/lugos/blob/main/typescript/packages/elysia/README.md) without Elysia: the AG-UI 1.0 mapping, the handler and its Server-Sent Events stream, the router with its approval queue, and an ASGI application.

**Usage tests:** [python/ag-ui/tests/usage/](https://github.com/belenos-org/lugos/tree/main/python/ag-ui/tests/usage), one complete offline program per task: serve an agent, decide in `start` who runs what, map run events, record approval requests, resume a run from the client's answers, ask the user to fill a form, keep a conversation, serve a durable run, show tool results as activities, stop a run when the client leaves; then, through the router: serve agents over HTTP, approve, edit or deny a tool call, decide who may answer, ask through a form, list the approval queue, keep conversations on the server, recover a durable run, wrap the approval desk, and serve the router through ASGI.

## Purpose

Streams a lugos run to any AG-UI 1.0 client ([ADR 0006](https://github.com/belenos-org/lugos/blob/main/docs/decisions/0006-protocols-and-elysia.md), section 4; [ADR 0024](https://github.com/belenos-org/lugos/blob/main/docs/decisions/0024-python-protocol-ports.md), section 3). It depends on `lugos-core` and `lugos-hitl` (whose approval desk the router uses), and on no web framework.

- **`agui_events`**, a pure mapping of a run's `AgentEvent`s to AG-UI events: the same events always give the same AG-UI events, with no clock, no ids and no I/O.
- **Server-Sent Events framing**, one event per frame: `data: ` + the event's JSON text + a blank line. A field the event leaves out is omitted, never written `null`.
- **`agui_handler`**, a framework-neutral handler: it returns a `Serve`, an async function from an `HttpRequest` and an `AbortSignal` to an `HttpResponse` whose body is an async iterator of bytes. Any ASGI or other server can call it; the signal fires when the client leaves, and a server that stops reading closes the body with `aclose()`.
- **`agui_router`**, the port of the reference's Elysia plugin: one AG-UI route per agent at `POST {prefix}/agents/{name}/runs`, resumes checked and answered over a `lugos-hitl` approval desk, and the actor's queue at `GET {prefix}/approvals`. It is a `Serve` too.
- **`asgi_app`**, an ASGI 3 application over any `Serve`, written with the standard library's `asyncio`: run it under any ASGI server, or mount it in an ASGI framework.

## Install

Not on PyPI yet: install it from the repository, with `lugos-core` and `lugos-hitl` from the same repository, so that every lugos package comes from the same code:

```sh
pip install lugos-ag-ui@git+https://github.com/belenos-org/lugos#subdirectory=python/ag-ui \
  lugos-core@git+https://github.com/belenos-org/lugos#subdirectory=python/core \
  lugos-hitl@git+https://github.com/belenos-org/lugos#subdirectory=python/hitl
```

It needs Python 3.11 or later.

## Example

An agent served to one request, offline with a scripted model from `lugos-testing`; the client reads the frames from `RUN_STARTED` to `RUN_FINISHED`:

```python runnable
import asyncio
import json

from lugos.ag_ui import AguiStart, AguiStartContext, agui_handler
from lugos.core import (
    AbortController,
    Budget,
    FinishPart,
    FinishReason,
    HttpRequest,
    TextDeltaPart,
    define_agent,
)
from lugos.testing import fake_model

stop = FinishPart(finish_reason=FinishReason(unified="stop"))
model = fake_model([[TextDeltaPart(delta="Opens at 8:00."), stop]])
agent = define_agent(name="harbour", model=model, budget=Budget(max_steps=2))


def start(ctx: AguiStartContext) -> AguiStart:
    # The input becomes the run's user message; the body's tools, context and state never do.
    return AguiStart(input="When does the harbour open?")


serve = agui_handler(agent=agent, start=start)


async def main() -> None:
    body = {"threadId": "thread-1", "runId": "run-1", "messages": []}
    request = HttpRequest(
        url="http://localhost/agents/harbour/runs",
        method="POST",
        headers={"content-type": "application/json"},
        body=json.dumps(body).encode(),
    )
    response = await serve(request, AbortController().signal)
    text = b"".join([chunk async for chunk in response.body]).decode()
    types = [json.loads(frame[len("data: ") :])["type"] for frame in text.split("\n\n") if frame]
    assert response.headers["content-type"] == "text/event-stream"
    assert types[0] == "RUN_STARTED" and types[-1] == "RUN_FINISHED"
    print(types)


asyncio.run(main())
```

### The router behind an ASGI server

A scripted agent served by the router with approvals, as an ASGI application mounted under `/lugos`; a few lines play the ASGI server, offline:

```python runnable
import asyncio
import json

from lugos.ag_ui import AguiApprovals, AguiStart, AguiStartContext, agui_router, asgi_app
from lugos.core import (
    Budget,
    FinishPart,
    FinishReason,
    HttpRequest,
    HttpResponse,
    TextDeltaPart,
    define_agent,
)
from lugos.hitl import RecordOptions, create_approvals, memory_approval_store
from lugos.testing import fake_model, fixed_clock

stop = FinishPart(finish_reason=FinishReason(unified="stop"))
model = fake_model([[TextDeltaPart(delta="Opens at 8:00."), stop]])
harbour = define_agent(name="harbour", model=model, budget=Budget(max_steps=2))


def actor(request: HttpRequest) -> str | HttpResponse:
    # The application authenticates; here a header names the caller.
    return request.headers.get("x-user", "anonymous")


router = agui_router(
    agents={"harbour": harbour},
    start=lambda ctx: AguiStart(input="When does the harbour open?"),
    approvals=AguiApprovals(
        desk=create_approvals(store=memory_approval_store(), clock=fixed_clock(0)),
        actor=actor,
        can_answer=lambda actor, record, answer: actor == "editor",
        assign=lambda interrupts, context: RecordOptions(assignees=["editor"], ttl_ms=86_400_000),
    ),
)
app = asgi_app(router)


async def main() -> None:
    body = json.dumps({"threadId": "thread-1", "runId": "run-1", "messages": []}).encode()
    received = [{"type": "http.request", "body": body, "more_body": False}]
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
        "root_path": "/lugos",
        "headers": [(b"content-type", b"application/json"), (b"x-user", b"ana")],
    }
    await app(scope, receive, send)
    text = b"".join(m.get("body", b"") for m in sent[1:]).decode()
    types = [json.loads(frame[len("data: ") :])["type"] for frame in text.split("\n\n") if frame]
    assert sent[0]["status"] == 200 and types[-1] == "RUN_FINISHED"
    print(types)


asyncio.run(main())
```

With FastAPI, use [`lugos-fastapi`](https://github.com/belenos-org/lugos/blob/main/python/fastapi/README.md), whose router also runs your dependencies and waits for resumed runs at shutdown. Without it, or with Starlette, mount the application; FastAPI is not a dependency of `lugos-ag-ui`, and this block is checked by hand (10 Dec 2026: FastAPI 0.166.0, Starlette 1.10.0 and uvicorn 0.56.0 on CPython 3.14.10, a new run streamed `RUN_STARTED` to `RUN_FINISHED` under `/lugos`):

```python
from fastapi import FastAPI

api = FastAPI()
api.mount("/lugos", asgi_app(router))
# uvicorn module:api, then POST /lugos/agents/harbour/runs and GET /lugos/approvals
```

## API surface

Everything public is listed in `lugos.ag_ui.__all__`; the snapshot is [python/api/ag-ui.pyi](https://github.com/belenos-org/lugos/blob/main/python/api/ag-ui.pyi). The behaviour is the reference's, described in [`@lugos/ag-ui`](https://github.com/belenos-org/lugos/blob/main/typescript/packages/ag-ui/README.md) (the handler's options, conversations, durable runs, requests and responses, the mapping, what reaches the browser). Every function takes keyword arguments, and each hook may be synchronous or asynchronous.

- `agui_events(*, events, thread_id, run_id, interrupts=None)`: the AG-UI events of a run's events, with the client's ids, the reference's mapping ([`@lugos/ag-ui`](https://github.com/belenos-org/lugos/blob/main/typescript/packages/ag-ui/README.md)); `RUN_FINISHED` carries the output as `result` for `end`, left out when it is `None`, which AG-UI's schema forbids there. `interrupts` maps each `request_id` to its recorded `expires_at`.
- `agui_handler(*, agent, start, resume=None, interrupts=None, activities=None, conversations=None)`: returns a `Serve`. `agent` is any core `RunnableAgent`, such as a traced or audited agent.
  - `start(ctx: AguiStartContext)` returns `AguiStart(input, context, model, conversation_id, durable)`, or an `HttpResponse` that is sent as is.
  - `resume(ctx: AguiRequestContext)` returns `AguiResume(resume, approvals, context, model, release, durable)`, `AguiPending(pending=[AguiPendingRequest(request, expires_at)], run_id)`, `AguiUnrecorded(unrecorded, run_id)` or an `HttpResponse`.
  - `interrupts(events, ctx)` records the requests of an interrupted run and returns a `RecordedInterrupts`, the `expires_at` of each `request_id`.
  - `activities(event)` returns an `AguiActivity` (any object with `message_id`, `activity_type`, `content` and `replace`, such as `ActivitySnapshotEvent` or the `A2uiActivity` of `lugos-a2ui`) or `None`.
  - `conversations` is a `ConversationStore`.
- `AguiStartContext` (`request`, `body`, `resuming`), `AguiRequestContext` (`request`, `body`), `AguiStart`, `AguiResume`, `AguiPending`, `AguiPendingRequest`, `AguiUnrecorded`, `AguiActivity` and `RecordedInterrupts`: the values the hooks take and return.
- `Serve`: `Callable[[HttpRequest, AbortSignal], Awaitable[HttpResponse]]`, the shape of a transport's `send` read from the server side.
- The AG-UI 1.0 events lugos writes, as frozen dataclasses with snake_case fields: `RunStartedEvent`, `RunFinishedEvent` (with `RunFinishedOutcome`, `AguiInterrupt` and `TokenUsage`), `RunErrorEvent`, `StepStartedEvent`, `StepFinishedEvent`, `TextMessageStartEvent`, `TextMessageContentEvent`, `TextMessageEndEvent`, `ToolCallStartEvent`, `ToolCallArgsEvent`, `ToolCallEndEvent`, `ToolCallResultEvent`, `CustomEvent` and `ActivitySnapshotEvent`. `AguiEvent` is their union, and `agui_event_to_json(event)` gives an event's wire form, in camelCase, with absent fields omitted.
- `AguiRunInput`, `AguiMessage` and `AguiResumeEntry`: a `RunAgentInput` body after lugos's structural check; each keeps its whole JSON object in `fields`, for `start`.
- `agui_router(*, agents, start, approvals=None, activities=None, conversations=None, prefix="")`: returns a `Serve` answering `POST {prefix}/agents/{name}/runs` (404 `Unknown agent.` for an unknown name) and, with `approvals`, `GET {prefix}/approvals` (the actor's pending requests, as JSON); any other path or method gets 404 `Not found.`. The behaviour is the reference plugin's, described in [`@lugos/elysia`](https://github.com/belenos-org/lugos/blob/main/typescript/packages/elysia/README.md) (the resume order, durable runs, the security notes); `agents` maps route names to agents (any core `RunnableAgent`), whose names must be distinct.
  - `AguiApprovals(desk, actor, can_answer, assign, on_refusal=None)`: `desk` is a `lugos-hitl` `ApprovalDesk`; `actor(request)` returns the caller as a `str`, or an `HttpResponse` sent as is; `can_answer(actor, record, answer)` consents only by returning exactly `True`; `assign(interrupts, context)` returns a `RecordOptions`, given an `AguiAssignContext(request, actor)`; `on_refusal(refusal)` is awaited with an `AguiRefusal(status, actor, request_ids, run_id)` before each resume the router refuses before the desk. A missing hook, an `on_refusal` that is not callable, or two agents with one name raise `LugosConfigError` when the router is built.
- `asgi_app(serve, *, max_body=None)`: returns an `AsgiApp`, an ASGI 3 application `(scope, receive, send)`. It reads the body across `http.request` messages, routes on the path below `root_path`, kept percent-encoded as the server received it (`raw_path`, else `path` encoded again) so that an agent name is decoded once, streams the response with `more_body`, answers `lifespan` startup and shutdown (shutdown once the runs being served have ended, see the behaviour notes), and closes a websocket. When the client leaves (`http.disconnect`, or a `send` that raises), it fires the request's signal and closes the body: a new run stops, a resumed run goes on with its frames dropped. Messages are typed as mappings of `str` to `object`, so that a server's or framework's own types fit.

## Behaviour notes

- **A new run stops when its client leaves**: when the signal fires or when the server closes the body. **A resumed run is detached**: it runs to its end and its late frames are dropped, since an approved `write` tool must not be left half done once its run was claimed.
- **Graceful shutdown**: on `lifespan.shutdown`, `asgi_app` waits until every run that this application still serves has ended, detached resumed runs included (runs another application of the process serves are not waited for), before it answers `lifespan.shutdown.complete`, so that an approved `write` tool is not cut off halfway. lugos sets no bound on that wait (no timer): a run ends through its tools and its budget, and the bound is the server's or the process manager's (for example the grace period before a `SIGKILL`). The drain needs the `lifespan` scope: an application mounted in FastAPI gets none, since "starting the main application runs only the main application's lifespan" ([FastAPI, Lifespan Events](https://fastapi.tiangolo.com/advanced/lifespan/), checked 11 Dec 2026), so serve `asgi_app` as the server's application, or use `lugos-fastapi`, when resumed runs must be drained.
- **Claim and release**: the handler awaits `release` before answering 500 when `agent.run` refuses a resume, and calls it once after the run's terminal event only when no work can have happened (`run.error` right after `run.started`, with only `usage` between them, for a resume that approves no tool call).
- **The request body size limit is yours to set.** `asgi_app` reads the whole body before it routes the request and before any hook runs, and lugos sets no limit by default, so an unauthenticated client can make it buffer a body of any size. Set it with `asgi_app(serve, max_body=1_000_000)`, in bytes, or in the server or the reverse proxy in front of it. A larger body gets 413 and never reaches `serve`: at once when its `content-length` says so, else at the first chunk past the limit, the rest unread. A value that is not a positive integer raises `LugosConfigError`.
- **Cross-site requests.** A run or a resume whose `content-type` is not `application/json` gets 415 before its body is parsed or a hook runs, so a page on another site cannot make a browser post one, with the cookies it holds for your site, unless a CORS preflight allows that site. The handler and the router read no `Origin` header and set no CORS header: do not let your CORS policy accept any origin with credentials. As a second barrier, when `start`, `resume` or the router's `actor` identify the caller from a cookie, or from other credentials the browser attaches on its own, check the `Origin` header against your own origins in that hook and answer any other, or none, with a 403 `HttpResponse`; or authenticate with a header such as `authorization`, which a cross-site page cannot set without a preflight.
- **Refusals before the run** are `text/plain` answers: 415 for a `content-type` other than `application/json`, 400 for a body that is not a `RunAgentInput`, for `resume` entries without a `resume` hook, or for a `start` that gives no input; 500, with a generic text, for a hook that raises or an `agent.run` that refuses its options.

## Non-goals

- No server and no framework binding here ([`lugos-fastapi`](https://github.com/belenos-org/lugos/blob/main/python/fastapi/README.md) is FastAPI's): the handler and the router take an `HttpRequest` and return an `HttpResponse`, and `asgi_app` speaks ASGI to whichever server or framework the application runs.
- No keep-alive timer and no protocol-buffer encoding.
- No business policy: who may start or resume a run is decided by the caller's hooks.
- No frontend tools, shared state or message snapshots; one AG-UI run is one lugos run with one input.
- No default provider, no network call of its own and no telemetry.

## Licence

CeCILL-C, as the rest of lugos ([LICENSE](https://github.com/belenos-org/lugos/blob/main/python/ag-ui/LICENSE), [LICENSE.fr](https://github.com/belenos-org/lugos/blob/main/python/ag-ui/LICENSE.fr)).
