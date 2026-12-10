# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/ag-ui/test/usage/stop-a-run-when-the-client-leaves.test.ts
"""Task: know what happens when the client leaves.

A new run stops when the request's signal aborts or the reader closes the response body: its model
call is aborted and the run ends `aborted`. A resumed run is detached: an approved `write` tool must
not be left half done, so it runs to its end and the handler drops the frames nobody reads. The
guide states the rule: https://github.com/belenos-org/lugos/tree/main/python/ag-ui/README.md
"""

import asyncio
import json
from collections.abc import AsyncIterator, Sequence

from lugos.ag_ui import (
    AguiRequestContext,
    AguiResume,
    AguiStart,
    AguiStartContext,
    agui_handler,
)
from lugos.core import (
    AbortController,
    AbortSignal,
    AgentEvent,
    Approvals,
    Approved,
    Budget,
    FinishPart,
    FinishReason,
    HttpRequest,
    HttpResponse,
    Interrupted,
    JsonValue,
    ModelPort,
    ModelRequest,
    ModelStreamPart,
    RunFinished,
    TextDeltaPart,
    Tool,
    ToolCall,
    ToolContext,
    define_agent,
)
from lugos.testing import OfflineAsyncTestCase, fake_model


class SlowModel:
    """A model that streams one delta, then waits until its model call is aborted."""

    def __init__(self) -> None:
        """Start with no model call."""
        self.signals: list[AbortSignal] = []

    @property
    def id(self) -> str:
        """The model's id."""
        return "slow:model"

    def stream(self, request: ModelRequest, signal: AbortSignal) -> AsyncIterator[ModelStreamPart]:
        """Stream one delta, then wait for the abort and raise its reason."""
        self.signals.append(signal)
        return self._stream(signal)

    async def _stream(self, signal: AbortSignal) -> AsyncIterator[ModelStreamPart]:
        yield TextDeltaPart(delta="Thinking")
        await signal.wait()
        signal.throw_if_aborted()


class SignalsOf:
    """A model that forwards each model call to `model` and keeps the call's signal."""

    def __init__(self, model: ModelPort) -> None:
        """Forward to `model`."""
        self.signals: list[AbortSignal] = []
        self._model = model

    @property
    def id(self) -> str:
        """The wrapped model's id."""
        return self._model.id

    def stream(self, request: ModelRequest, signal: AbortSignal) -> AsyncIterator[ModelStreamPart]:
        """Keep the signal, then stream the wrapped model's reply."""
        self.signals.append(signal)
        return self._model.stream(request, signal)


def posted(body: dict[str, JsonValue]) -> HttpRequest:
    """Return the POST of a `RunAgentInput` with `body`'s keys."""
    whole: dict[str, JsonValue] = {"threadId": "thread-1", "runId": "run-1", "messages": []}
    return HttpRequest(
        url="http://localhost/agents/editor/runs",
        method="POST",
        headers={"content-type": "application/json"},
        body=json.dumps({**whole, **body}).encode(),
    )


async def read_until(response: HttpResponse, marker: str) -> str:
    """Read the body until a frame contains `marker`; return the text read."""
    text = ""
    while marker not in text:
        chunk = await anext(response.body, None)
        if chunk is None:
            break
        text += chunk.decode()
    return text


async def close(response: HttpResponse) -> None:
    """Close the response body, as a reader that leaves does."""
    aclose = getattr(response.body, "aclose", None)
    if aclose is not None:
        await aclose()


async def _nothing() -> AsyncIterator[bytes]:
    return
    yield


def _essay(_ctx: AguiStartContext) -> AguiStart:
    return AguiStart(input="Write a long essay.")


def _draft(_ctx: AguiStartContext) -> AguiStart:
    return AguiStart(input="Publish my draft.")


class StoppingARunWhenTheClientLeavesTest(OfflineAsyncTestCase):
    """Stop a run when the client leaves."""

    async def test_leave(self) -> None:
        """given a new run and a resumed run, when the client aborts the request or cancels the
        response body, then the new run stops: its model call is aborted and the stream ends with
        RUN_FINISHED cancelled, stopReason aborted; and the approved resume still finishes: its
        tool completes, its next model call is not aborted, and it ends with end
        """
        # A new run, aborted by its request's signal.
        aborted = SlowModel()
        serve_new = agui_handler(
            agent=define_agent(name="editor", model=aborted, budget=Budget(max_steps=2)),
            start=_essay,
        )
        leaving = AbortController()
        response = await serve_new(posted({}), leaving.signal)
        rest = await read_until(response, "TEXT_MESSAGE_CONTENT")
        leaving.abort()
        rest += b"".join([chunk async for chunk in response.body]).decode()

        self.assertEqual([signal.aborted for signal in aborted.signals], [True])
        last = json.loads(rest.strip().split("\n\n")[-1][len("data: ") :])
        self.assertEqual(
            (last["type"], last["outcome"], last["metadata"]),
            ("RUN_FINISHED", {"type": "cancelled"}, {"lugos": {"stopReason": "aborted"}}),
        )

        # A new run whose reader closes the response body.
        cancelled = SlowModel()
        serve_cancelled = agui_handler(
            agent=define_agent(name="editor", model=cancelled, budget=Budget(max_steps=2)),
            start=_essay,
        )
        response = await serve_cancelled(posted({}), AbortController().signal)
        await read_until(response, "TEXT_MESSAGE_CONTENT")
        await close(response)
        await asyncio.sleep(0)

        self.assertEqual([signal.aborted for signal in cancelled.signals], [True])

        # A resumed run: once an approved write tool runs, the client cannot stop it.
        executed: list[str] = []
        started = asyncio.Event()
        finished = asyncio.Event()

        async def run_publish(_input: JsonValue, _ctx: ToolContext) -> JsonValue:
            started.set()
            await finished.wait()
            executed.append("published")
            return {"published": True}

        publish: Tool[JsonValue] = Tool(
            name="publish",
            description="Publishes the draft.",
            input_schema={"type": "object"},
            effect="write",
            needs_approval=True,
            execute=run_publish,
        )
        model = SignalsOf(
            fake_model(
                [
                    [
                        ToolCall(call_id="call-1", name="publish", input="{}"),
                        FinishPart(finish_reason=FinishReason(unified="tool-calls")),
                    ],
                    [
                        TextDeltaPart(delta="Published."),
                        FinishPart(finish_reason=FinishReason(unified="stop")),
                    ],
                ]
            )
        )
        paused: list[Interrupted] = []
        end: asyncio.Future[str] = asyncio.get_running_loop().create_future()

        def interrupts(events: Sequence[Interrupted], _ctx: AguiRequestContext) -> dict[str, str]:
            paused.extend(events)
            return {}

        def resume(_ctx: AguiRequestContext) -> AguiResume | HttpResponse:
            if not paused:
                return HttpResponse(status=404, headers={}, body=_nothing())
            event = paused[0]
            approvals: Approvals = {event.request.request_id: Approved()}
            return AguiResume(resume=event.state, approvals=approvals)

        # Activities see every event, so this one tells the test how the resumed run ended.
        def activities(event: AgentEvent) -> None:
            if isinstance(event, RunFinished) and event.stop_reason != "interrupted":
                end.set_result(event.stop_reason)

        serve = agui_handler(
            agent=define_agent(
                name="editor", model=model, tools=[publish], budget=Budget(max_steps=4)
            ),
            start=_draft,
            interrupts=interrupts,
            resume=resume,
            activities=activities,
        )
        first = await serve(posted({}), AbortController().signal)
        async for _chunk in first.body:
            pass
        client = AbortController()

        response = await serve(
            posted(
                {
                    "runId": "run-2",
                    "resume": [{"interruptId": paused[0].request.request_id, "status": "resolved"}],
                }
            ),
            client.signal,
        )
        await started.wait()
        client.abort()
        await close(response)
        finished.set()

        self.assertEqual(await end, "end")
        self.assertEqual(executed, ["published"])
        self.assertEqual([signal.aborted for signal in model.signals], [False, False])
