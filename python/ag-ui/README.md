# lugos-ag-ui (Python)

> **Status: pre-alpha.** Milestone M19, wave 4. The Python implementation of [`@lugos/ag-ui`](https://github.com/belenos-org/lugos/blob/main/typescript/packages/ag-ui/README.md): the AG-UI 1.0 mapping, the handler and its Server-Sent Events stream.

**Usage tests:** [python/ag-ui/tests/usage/](https://github.com/belenos-org/lugos/tree/main/python/ag-ui/tests/usage), one complete offline program per task: serve an agent, decide in `start` who runs what, map run events, record approval requests, resume a run from the client's answers, ask the user to fill a form, keep a conversation, serve a durable run, show tool results as activities, and stop a run when the client leaves.

## Purpose

Streams a lugos run to any AG-UI 1.0 client ([ADR 0006](https://github.com/belenos-org/lugos/blob/main/docs/decisions/0006-protocols-and-elysia.md), section 4; [ADR 0024](https://github.com/belenos-org/lugos/blob/main/docs/decisions/0024-python-protocol-ports.md), section 3). It depends on `lugos-core` only, and on no web framework.

- **`agui_events`**, a pure mapping of a run's `AgentEvent`s to AG-UI events: the same events always give the same AG-UI events, with no clock, no ids and no I/O.
- **Server-Sent Events framing**, one event per frame: `data: ` + the event's JSON text + a blank line. A field the event leaves out is omitted, never written `null`.
- **`agui_handler`**, a framework-neutral handler: it returns a `Serve`, an async function from an `HttpRequest` and an `AbortSignal` to an `HttpResponse` whose body is an async iterator of bytes. Any ASGI or other server can call it; the signal fires when the client leaves, and a server that stops reading closes the body with `aclose()`.

## Install

```sh
pip install lugos-ag-ui lugos-core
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

## API surface

Everything public is listed in `lugos.ag_ui.__all__`; the snapshot is [python/api/ag-ui.pyi](https://github.com/belenos-org/lugos/blob/main/python/api/ag-ui.pyi). The behaviour is the reference's, described in [`@lugos/ag-ui`](https://github.com/belenos-org/lugos/blob/main/typescript/packages/ag-ui/README.md) (the handler's options, conversations, durable runs, requests and responses, the mapping, what reaches the browser). Every function takes keyword arguments, and each hook may be synchronous or asynchronous.

- `agui_events(*, events, thread_id, run_id, interrupts=None)`: the AG-UI events of a run's events, with the client's ids. `interrupts` maps each `request_id` to its recorded `expires_at`.
- `agui_handler(*, agent, start, resume=None, interrupts=None, activities=None, conversations=None)`: returns a `Serve`.
  - `start(ctx: AguiStartContext)` returns `AguiStart(input, context, model, conversation_id, durable)`, or an `HttpResponse` that is sent as is.
  - `resume(ctx: AguiRequestContext)` returns `AguiResume(resume, approvals, context, model, release, durable)`, `AguiPending(pending=[AguiPendingRequest(request, expires_at)], run_id)`, `AguiUnrecorded(unrecorded, run_id)` or an `HttpResponse`.
  - `interrupts(events, ctx)` records the requests of an interrupted run and returns a `RecordedInterrupts`, the `expires_at` of each `request_id`.
  - `activities(event)` returns an `AguiActivity` (any object with `message_id`, `activity_type`, `content` and `replace`, such as `ActivitySnapshotEvent` or the `A2uiActivity` of `lugos-a2ui`) or `None`.
  - `conversations` is a `ConversationStore`.
- `AguiStartContext` (`request`, `body`, `resuming`), `AguiRequestContext` (`request`, `body`), `AguiStart`, `AguiResume`, `AguiPending`, `AguiPendingRequest`, `AguiUnrecorded`, `AguiActivity` and `RecordedInterrupts`: the values the hooks take and return.
- `Serve`: `Callable[[HttpRequest, AbortSignal], Awaitable[HttpResponse]]`, the shape of a transport's `send` read from the server side.
- The AG-UI 1.0 events lugos writes, as frozen dataclasses with snake_case fields: `RunStartedEvent`, `RunFinishedEvent` (with `RunFinishedOutcome`, `AguiInterrupt` and `TokenUsage`), `RunErrorEvent`, `StepStartedEvent`, `StepFinishedEvent`, `TextMessageStartEvent`, `TextMessageContentEvent`, `TextMessageEndEvent`, `ToolCallStartEvent`, `ToolCallArgsEvent`, `ToolCallEndEvent`, `ToolCallResultEvent`, `CustomEvent` and `ActivitySnapshotEvent`. `AguiEvent` is their union, and `agui_event_to_json(event)` gives an event's wire form, in camelCase, with absent fields omitted.
- `AguiRunInput`, `AguiMessage` and `AguiResumeEntry`: a `RunAgentInput` body after lugos's structural check; each keeps its whole JSON object in `fields`, for `start`.

## Behaviour notes

- **A new run stops when its client leaves**: when the signal fires or when the server closes the body. **A resumed run is detached**: it runs to its end and its late frames are dropped, since an approved `write` tool must not be left half done once its run was claimed.
- **Claim and release**: the handler awaits `release` before answering 500 when `agent.run` refuses a resume, and calls it once after the run's terminal event only when no work can have happened (`run.error` right after `run.started`, with only `usage` between them, for a resume that approves no tool call).
- **Refusals before the run** are `text/plain` answers: 400 for a body that is not a `RunAgentInput`, for `resume` entries without a `resume` hook, or for a `start` that gives no input; 500, with a generic text, for a hook that raises or an `agent.run` that refuses its options.

## Non-goals

- No server and no framework binding here: the handler takes an `HttpRequest` and returns an `HttpResponse`.
- No keep-alive timer and no protocol-buffer encoding.
- No business policy: who may start or resume a run is decided by the caller's hooks.
- No frontend tools, shared state or message snapshots; one AG-UI run is one lugos run with one input.
- No default provider, no network call of its own and no telemetry.

## Licence

CeCILL-C, as the rest of lugos ([LICENSE](https://github.com/belenos-org/lugos/blob/main/python/ag-ui/LICENSE), [LICENSE.fr](https://github.com/belenos-org/lugos/blob/main/python/ag-ui/LICENSE.fr)).
