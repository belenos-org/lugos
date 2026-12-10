# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/ag-ui/test/usage/serve-a-durable-run.test.ts
"""Task: serve a durable run, whose state is saved at each save point so that it survives a crash.

`start` returns a `SavePort` as `durable` (in an application, the one the approval desk of
lugos-hitl or its own run store gives); the run's record is created before RUN_STARTED is written.
When a process died after a run paused but before its requests were recorded, the `resume` hook
answers `AguiUnrecorded(unrecorded=..., run_id=...)`: the handler records them through
`interrupts` and streams the interrupt outcome, and nothing runs. The README describes it
("Durable runs"): https://github.com/belenos-org/lugos/tree/main/python/ag-ui/README.md
"""

import asyncio
import json
from collections.abc import Sequence
from typing import Literal

from lugos.ag_ui import (
    AguiRequestContext,
    AguiResume,
    AguiStart,
    AguiStartContext,
    AguiUnrecorded,
    agui_handler,
)
from lugos.core import (
    AbortController,
    Budget,
    FinishPart,
    FinishReason,
    HttpRequest,
    HttpResponse,
    Interrupted,
    JournalEntry,
    JsonValue,
    Save,
    SaveEnd,
    SaveEntry,
    SaveState,
    StopEnd,
    TextDeltaPart,
    Tool,
    ToolCall,
    ToolContext,
    define_agent,
)
from lugos.testing import OfflineAsyncTestCase, fake_model


class MemorySavePort:
    """A save port over an in-memory record; it logs each save and answers on a later turn."""

    def __init__(self, log: list[str], journal: Sequence[JournalEntry] = ()) -> None:
        """Log into `log`; `journal` is the stored journal the run reads."""
        self.saves: list[Save] = []
        self._log = log
        self._journal = tuple(journal)

    @property
    def journal(self) -> Sequence[JournalEntry]:
        """The journal of the record."""
        return self._journal

    async def save(self, save: Save) -> Literal["ok", "lost"]:
        """Record `save`, then answer `ok`."""
        self.saves.append(save)
        self._log.append(f"save {save.point}")
        await asyncio.sleep(0)
        return "ok"


def _published(_input: JsonValue, _ctx: ToolContext) -> JsonValue:
    return {"published": True}


publish: Tool[JsonValue] = Tool(
    name="publish",
    description="Publishes the draft.",
    input_schema={"type": "object"},
    effect="write",
    needs_approval=True,
    execute=_published,
)


def posted(body: dict[str, JsonValue]) -> HttpRequest:
    """Return the POST of a `RunAgentInput` with `body`'s keys."""
    whole: dict[str, JsonValue] = {"threadId": "thread-1", "messages": [], **body}
    return HttpRequest(
        url="http://localhost/agents/editor/runs",
        method="POST",
        headers={"content-type": "application/json"},
        body=json.dumps(whole).encode(),
    )


async def read_text(response: HttpResponse) -> str:
    """Read the whole body as text."""
    return b"".join([chunk async for chunk in response.body]).decode()


def frames_of(text: str) -> list[dict[str, JsonValue]]:
    """Return the events of an SSE body."""
    return [
        json.loads(frame[len("data: ") :])
        for frame in text.split("\n\n")
        if frame.startswith("data: ")
    ]


def expiries(events: Sequence[Interrupted], _ctx: AguiRequestContext) -> dict[str, str]:
    """Record nothing, and give each request the same far expiry."""
    return {event.request.request_id: "2200-01-01T00:00:00.000Z" for event in events}


class ServingADurableRunTest(OfflineAsyncTestCase):
    """Serve a durable run."""

    async def test_created_before_run_started(self) -> None:
        """given a start hook that returns a save port as durable, when a client starts a run,
        then the run is saved as created before the client reads RUN_STARTED
        """
        log: list[str] = []
        durable = MemorySavePort(log)

        def start(_ctx: AguiStartContext) -> AguiStart:
            return AguiStart(input="Summarise my draft.", durable=durable)

        serve = agui_handler(
            agent=define_agent(
                name="editor",
                model=fake_model(
                    [
                        [
                            TextDeltaPart(delta="Done."),
                            FinishPart(finish_reason=FinishReason(unified="stop")),
                        ]
                    ]
                ),
                budget=Budget(max_steps=2),
            ),
            start=start,
        )

        response = await serve(posted({"runId": "run-1"}), AbortController().signal)
        first = await anext(response.body)
        log.append(first.decode()[: len('data: {"type":"RUN_STARTED"')])
        async for _chunk in response.body:
            pass

        # The record exists before the client learns of the run.
        self.assertEqual(log[0], "save created")
        self.assertGreater(log.index('data: {"type":"RUN_STARTED"'), 0)
        last = durable.saves[-1]
        assert isinstance(last, SaveEnd)
        self.assertEqual(last.point, "end")
        assert isinstance(last.end, StopEnd)
        self.assertEqual(last.end.stop_reason, "end")

    async def test_unrecorded(self) -> None:
        """given a durable run that paused but whose requests were never recorded, when the client
        sends a resume and the hook answers unrecorded, then the interrupts hook records them with
        this request, the client reads the interrupt outcome, and no model call is made
        """
        log: list[str] = []
        durable = MemorySavePort(log)
        model = fake_model(
            [
                [
                    ToolCall(call_id="call-1", name="publish", input="{}"),
                    FinishPart(finish_reason=FinishReason(unified="tool-calls")),
                ]
            ]
        )
        recorded: list[tuple[list[Interrupted], str]] = []
        store_up = False
        agent = define_agent(
            name="editor", model=model, tools=[publish], budget=Budget(max_steps=2)
        )

        def start(_ctx: AguiStartContext) -> AguiStart:
            return AguiStart(input="Publish my draft.", durable=durable)

        def interrupts(events: Sequence[Interrupted], ctx: AguiRequestContext) -> dict[str, str]:
            # The approval store is down the first time: the requests stay unrecorded.
            if not store_up:
                raise RuntimeError("the approval store is down")
            recorded.append((list(events), ctx.body.run_id))
            return expiries(events, ctx)

        failed = await read_text(
            await agui_handler(agent=agent, start=start, interrupts=interrupts)(
                posted({"runId": "run-1"}), AbortController().signal
            )
        )
        self.assertIn('"code":"interrupt_not_recorded"', failed)

        # Later, the durable record still holds the paused state and its requests.
        saved = next(save for save in durable.saves if save.point == "interrupt")
        assert isinstance(saved, SaveState)
        state = saved.state
        store_up = True

        def resume(_ctx: AguiRequestContext) -> AguiUnrecorded:
            return AguiUnrecorded(
                unrecorded=[
                    Interrupted(request=request, state=state) for request in state.approvals
                ],
                run_id=state.run_id,
            )

        serve = agui_handler(agent=agent, start=start, interrupts=interrupts, resume=resume)

        text = await read_text(
            await serve(
                posted(
                    {"runId": "run-2", "resume": [{"interruptId": "any", "status": "resolved"}]}
                ),
                AbortController().signal,
            )
        )
        frames = frames_of(text)

        self.assertEqual(
            recorded,
            [([Interrupted(request=request, state=state) for request in state.approvals], "run-2")],
        )
        self.assertEqual(len(frames), 2)
        started, finished = frames
        self.assertEqual(
            (started["type"], started["runId"], started["metadata"]),
            ("RUN_STARTED", "run-2", {"lugos": {"runId": state.run_id}}),
        )
        self.assertEqual((finished["type"], finished["runId"]), ("RUN_FINISHED", "run-2"))
        outcome = finished["outcome"]
        assert isinstance(outcome, dict)
        interrupts_read = outcome["interrupts"]
        assert isinstance(interrupts_read, list) and isinstance(interrupts_read[0], dict)
        self.assertEqual(outcome["type"], "interrupt")
        self.assertEqual(len(interrupts_read), 1)
        self.assertEqual(
            {key: interrupts_read[0][key] for key in ("id", "reason", "toolCallId")},
            {
                "id": state.approvals[0].request_id,
                "reason": "tool_approval",
                "toolCallId": "call-1",
            },
        )
        self.assertEqual(len(model.requests), 1)

    async def test_outcome_unknown(self) -> None:
        """given a durable run whose process died while a write tool ran, when the client resumes
        it from its last checkpoint, then the client reads an outcome_unknown interrupt with the
        idempotency key the tool received, and the tool does not run again
        """
        keys: list[str] = []

        def send_invoice(_input: JsonValue, ctx: ToolContext) -> JsonValue:
            keys.append(ctx.idempotency_key)
            return {"sent": True}

        send: Tool[JsonValue] = Tool(
            name="send_invoice",
            description="Sends the invoice.",
            input_schema={"type": "object"},
            effect="write",
            execute=send_invoice,
        )
        agent = define_agent(
            name="billing",
            model=fake_model(
                [
                    [
                        ToolCall(call_id="call-1", name="send_invoice", input="{}"),
                        FinishPart(finish_reason=FinishReason(unified="tool-calls")),
                    ],
                    [
                        TextDeltaPart(delta="Sent."),
                        FinishPart(finish_reason=FinishReason(unified="stop")),
                    ],
                ]
            ),
            tools=[send],
            budget=Budget(max_steps=4),
        )
        first = MemorySavePort([])

        def start_durable(_ctx: AguiStartContext) -> AguiStart:
            return AguiStart(input="Send the invoice.", durable=first)

        await read_text(
            await agui_handler(agent=agent, start=start_durable, interrupts=expiries)(
                posted({"runId": "run-1"}), AbortController().signal
            )
        )
        # The record as a crash right after the tool call began would have left it: the checkpoint
        # of the reply, and a journal entry with no outcome.
        checkpoint = next(save for save in first.saves if save.point == "reply")
        begin = next(save for save in first.saves if save.point == "begin")
        assert isinstance(checkpoint, SaveState)
        assert isinstance(begin, SaveEntry)
        key = begin.entry.key

        def start(_ctx: AguiStartContext) -> AguiStart:
            return AguiStart(input="Send the invoice.")

        # The resume runs over the claimed record: its own save port, with the stored journal.
        def resume(_ctx: AguiRequestContext) -> AguiResume:
            return AguiResume(
                resume=checkpoint.state,
                approvals={},
                durable=MemorySavePort([], [JournalEntry(key=key)]),
            )

        serve = agui_handler(agent=agent, start=start, interrupts=expiries, resume=resume)

        text = await read_text(
            await serve(
                posted(
                    {"runId": "run-2", "resume": [{"interruptId": "recover", "status": "resolved"}]}
                ),
                AbortController().signal,
            )
        )
        last: dict[str, JsonValue] = json.loads(text.strip().split("\n\n")[-1][len("data: ") :])

        self.assertEqual(last["type"], "RUN_FINISHED")
        outcome = last["outcome"]
        assert isinstance(outcome, dict)
        interrupts_read = outcome["interrupts"]
        assert isinstance(interrupts_read, list) and isinstance(interrupts_read[0], dict)
        self.assertEqual(outcome["type"], "interrupt")
        self.assertEqual(len(interrupts_read), 1)
        self.assertEqual(
            {
                field: interrupts_read[0][field]
                for field in ("reason", "message", "toolCallId", "metadata")
            },
            {
                "reason": "outcome_unknown",
                "message": "send_invoice may have run: its outcome is unknown",
                "toolCallId": "call-1",
                # Approved, the tool runs again with this key, so it can tell a repeat.
                "metadata": {"lugos": {"effect": "write", "idempotencyKey": key}},
            },
        )
        self.assertEqual(keys, [key])
