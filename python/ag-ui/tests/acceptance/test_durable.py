# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/ag-ui/test/acceptance/durable.test.ts
"""Durable runs over AG-UI (ADR 0008, section 8): FR-DU4.

Through the package's entry point, the support client and save port doubles, never a run store.
Interrupts expire in 2200, as in the reference, whose client compares with real time.
"""

from collections.abc import AsyncIterator, Sequence
from dataclasses import dataclass

from lugos.ag_ui import (
    AguiRequestContext,
    AguiResume,
    AguiStart,
    AguiStartContext,
    AguiUnrecorded,
    RecordedInterrupts,
    Serve,
    agui_handler,
)
from lugos.core import (
    AbortController,
    AbortSignal,
    HttpRequest,
    HttpResponse,
    Interrupted,
    JournalEntry,
    JsonValue,
    OutcomeUnknown,
    SaveEntry,
    SaveState,
    ToolContext,
)
from lugos.testing import OfflineAsyncTestCase

from ..support.client import (
    ClientRun,
    parse_frames,
    read_text,
    run_body,
    run_request,
    verify,
)
from ..support.runs import SavePortDouble, acting, reply, scripted

EXPIRES_AT = "2200-01-02T00:00:00.000Z"


def _tapped(handler: Serve, log: list[str]) -> Serve:
    """Pass `handler`'s response on, pushing the type of each frame into `log` as it goes by."""

    async def serve(request: HttpRequest, signal: AbortSignal) -> HttpResponse:
        response = await handler(request, signal)

        async def body() -> AsyncIterator[bytes]:
            async for chunk in response.body:
                log.extend(str(frame["type"]) for frame in parse_frames(chunk.decode()))
                yield chunk

        return HttpResponse(status=response.status, headers=response.headers, body=body())

    return serve


@dataclass(frozen=True, slots=True, kw_only=True)
class _Recorded:
    """The request a client posted, and what it read of the run."""

    request: HttpRequest
    run: ClientRun


async def _run_recorded(handler: Serve, run_id: str, resume: JsonValue | None = None) -> _Recorded:
    """Post a run of thread `t1` to `handler`, with `resume` entries if any, and read it all."""
    body = run_body("t1", run_id)
    if resume is not None:
        body["resume"] = resume
    request = run_request(body)
    response = await handler(request, AbortController().signal)
    text = await read_text(response)
    frames = parse_frames(text)
    # The client completes the stream; the interop stage validates Python's streams against
    # `conformance/ag-ui/schema.json` (FR-PRO8).
    verify(frames)
    return _Recorded(request=request, run=ClientRun(response=response, text=text, frames=frames))


class DurableTest(OfflineAsyncTestCase):
    """FR-DU4: durable runs, recovered and unrecorded, over AG-UI."""

    async def test_durable_runs(self) -> None:
        """FR-DU4: given aguiHandler with a start returning a save port double as durable; a resume
        hook returning another double, then { unrecorded: events, runId }; a run that interrupts
        with an unknown-outcome request; a start that also returns a durable when resuming, when
        the client runs a new run, resumes the interrupted one, then sends a resume answered
        unrecorded, then the first double's created save comes before the RUN_STARTED frame is
        written; the unknown-outcome run ends with RUN_FINISHED outcome interrupt and one
        interrupt { id: requestId, reason: 'outcome_unknown', message, toolCallId } with
        metadata.lugos.effect: 'write' and metadata.lugos.idempotencyKey equal to the key; the
        resumed run saves through the resume's double, never start's; on unrecorded, the
        interrupts hook receives those events and the request context, the stream ends with the
        interrupt outcome listing them, and no model call is made; each event passes the schema;
        the client completes the streams
        """
        executed: list[str] = []

        def execute(_input: JsonValue, ctx: ToolContext) -> JsonValue:
            executed.append(ctx.idempotency_key)
            return {"published": True}

        publish = acting("publish", execute, effect="write", needs_approval=False)
        scripted_run = scripted(
            [reply([], [("call-publish", "publish")]), reply(["Published."])], tools=[publish]
        )
        agent, model = scripted_run.agent, scripted_run.model
        log: list[str] = []
        first = SavePortDouble(name="first", log=log)
        starts: list[AguiStartContext] = []

        def start(ctx: AguiStartContext) -> AguiStart:
            starts.append(ctx)
            return AguiStart(input="Publish it.", durable=first)

        seen: list[tuple[Sequence[Interrupted], AguiRequestContext]] = []

        def interrupts(
            events: Sequence[Interrupted], ctx: AguiRequestContext
        ) -> RecordedInterrupts:
            seen.append((events, ctx))
            return {event.request.request_id: EXPIRES_AT for event in events}

        # A new durable run: its first save point is applied before anything is streamed.
        created = await _run_recorded(
            _tapped(agui_handler(agent=agent, start=start, interrupts=interrupts), log), "r1"
        )
        # A frame written before the created save was answered would pass during the double's
        # wait.
        self.assertEqual(log[:2], ["first:created", "first:created:done"])
        self.assertEqual(
            next(entry for entry in log if not entry.startswith("first:")), "RUN_STARTED"
        )
        self.assertEqual(created.run.frames[-1].get("outcome"), {"type": "success"})
        self.assertEqual(len(executed), 1)
        opened = created.run.frames[0]
        self.assertEqual(opened["type"], "RUN_STARTED")
        metadata = opened.get("metadata")
        lugos = metadata.get("lugos") if isinstance(metadata, dict) else None
        self.assertIsInstance(lugos.get("runId") if isinstance(lugos, dict) else None, str)

        # The store as a process that died after publish's begin would have left it.
        checkpoint = next(
            save for save in first.saves if isinstance(save, SaveState) and save.point == "reply"
        )
        begin = next(
            save for save in first.saves if isinstance(save, SaveEntry) and save.point == "begin"
        )
        journal = [JournalEntry(key=begin.entry.key)]
        first_saves = len(first.saves)

        # The resume recovers it: start, asked when resuming, also gives a durable, never used.
        second = SavePortDouble(name="second", log=log, journal=journal)

        def resume(ctx: AguiRequestContext) -> AguiResume:
            started = start(AguiStartContext(request=ctx.request, body=ctx.body, resuming=True))
            return AguiResume(
                resume=checkpoint.state,
                approvals={},
                context=started.context,
                model=started.model,
                durable=second,
            )

        recovered = await _run_recorded(
            agui_handler(agent=agent, start=start, interrupts=interrupts, resume=resume),
            "r2",
            [{"interruptId": "recover", "status": "resolved"}],
        )
        self.assertEqual([ctx.resuming for ctx in starts], [False, True])
        self.assertEqual(len(first.saves), first_saves)
        self.assertIn("interrupt", [save.point for save in second.saves])
        self.assertEqual(len(executed), 1)
        self.assertEqual(len(seen), 1)
        unknown = list(seen[0][0])
        self.assertEqual(
            [event.request.outcome_unknown for event in unknown],
            [OutcomeUnknown(key=begin.entry.key)],
        )
        interrupt: dict[str, JsonValue] = {
            "id": unknown[0].request.request_id,
            "reason": "outcome_unknown",
            "message": "publish may have run: its outcome is unknown",
            "toolCallId": "call-publish",
            "expiresAt": EXPIRES_AT,
            "metadata": {"lugos": {"effect": "write", "idempotencyKey": begin.entry.key}},
        }
        outcome: JsonValue = {"type": "interrupt", "interrupts": [interrupt]}
        ended = recovered.run.frames[-1]
        self.assertEqual((ended["type"], ended.get("outcome")), ("RUN_FINISHED", outcome))

        # A resume whose requests were never recorded: recorded again, and nothing runs.
        lugos_run_id = unknown[0].state.run_id
        saves_before = [len(first.saves), len(second.saves)]

        def unrecorded_resume(_ctx: AguiRequestContext) -> AguiUnrecorded:
            return AguiUnrecorded(unrecorded=unknown, run_id=lugos_run_id)

        unrecorded = await _run_recorded(
            agui_handler(agent=agent, start=start, interrupts=interrupts, resume=unrecorded_resume),
            "r3",
            [{"interruptId": interrupt["id"], "status": "resolved", "payload": {}}],
        )
        self.assertEqual(len(seen), 2)
        events, ctx = seen[1]
        self.assertEqual(list(events), unknown)
        self.assertIs(ctx.request, unrecorded.request)
        self.assertEqual((ctx.body.thread_id, ctx.body.run_id), ("t1", "r3"))
        opened = unrecorded.run.frames[0]
        self.assertEqual(
            (opened["type"], opened.get("runId"), opened.get("metadata")),
            ("RUN_STARTED", "r3", {"lugos": {"runId": lugos_run_id}}),
        )
        last = unrecorded.run.frames[-1]
        last_metadata = last.get("metadata")
        last_lugos = last_metadata.get("lugos") if isinstance(last_metadata, dict) else None
        self.assertEqual(
            last_lugos.get("stopReason") if isinstance(last_lugos, dict) else None, "interrupted"
        )
        self.assertEqual((last["type"], last.get("outcome")), ("RUN_FINISHED", outcome))
        self.assertEqual(len(model.requests), 2)
        self.assertEqual(len(executed), 1)
        self.assertEqual([len(first.saves), len(second.saves)], saves_before)
