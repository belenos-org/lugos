# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/elysia/test/acceptance/plugin.test.ts
"""The router (ADR 0006, section 5): FR-EL1 to FR-EL5, through the package's entry point.

In process, as the reference's `app.handle`. Where the reference drives the official client,
these tests post the raw requests that client sends and check each stream as it does
(`frames_of`), the resume entries built by hand as `buildResumeArray` builds them.
"""

import asyncio
import json
from collections.abc import AsyncIterator, Callable, Sequence

from lugos.ag_ui import AguiAssignContext, AguiStart, AguiStartContext, agui_router
from lugos.core import (
    UNSET,
    AbortController,
    AbortSignal,
    ApprovalAnswer,
    ApprovalRecord,
    Approved,
    Budget,
    HttpResponse,
    Interrupted,
    JsonValue,
    ModelRequest,
    ModelStreamPart,
    define_agent,
)
from lugos.hitl import RecordOptions
from lugos.testing import (
    FakeModel,
    OfflineAsyncTestCase,
    deny_network,
    fake_model,
    fixed_clock,
    sequential_ids,
)

from ..support.client import (
    FrameReader,
    content_type,
    parse_frames,
    read_into,
    read_text,
    types_of,
    verify,
    within,
)
from ..support.client import Log as FrameLog
from ..support.router import (
    DAY,
    FUTURE,
    HangingModel,
    Harness,
    Latch,
    Ran,
    assert_matches,
    frames_of,
    new_run_body,
    raw_request,
    resolved,
    response_of,
    text_turn,
    tool_results_seen,
    tool_turn,
)

EXPIRES_AT = "2200-01-02T00:00:00.000Z"
"""`new Date(FUTURE + DAY).toISOString()`: the harness clock plus the assigned day."""


async def _settle() -> None:
    """Let pending tasks and timers run, so that what was going to start has started."""
    await asyncio.sleep(0.02)


async def _until(condition: Callable[[], bool]) -> None:
    """Wait until `condition` holds, a few event-loop turns at most."""
    for _ in range(200):
        if condition():
            break
        await asyncio.sleep(0.001)
    assert condition()


class _Recording:
    """A scripted model that also records the signal of each model call."""

    def __init__(self, model: FakeModel) -> None:
        """Answer as `model` does."""
        self.model = model
        self.signals: list[AbortSignal] = []

    @property
    def id(self) -> str:
        """The scripted model's id."""
        return self.model.id

    def stream(self, request: ModelRequest, signal: AbortSignal) -> AsyncIterator[ModelStreamPart]:
        """Record `signal`, then stream the scripted reply."""
        self.signals.append(signal)
        return self.model.stream(request, signal)


async def _quietly_read(response: HttpResponse) -> str:
    """Read a body to its end, as `text().catch(() => '')` does."""
    try:
        return await read_text(response)
    except Exception:
        return ""


class PluginTest(OfflineAsyncTestCase):
    """FR-EL1 to FR-EL5: runs, aborts, resumes and refusals through the router."""

    async def test_fr_el1(self) -> None:
        """FR-EL1: given an Elysia app using lugos({ agents: { reader }, start }) with a scripted
        agent under the suite-wide denyNetwork, when the client runs reader on Bun and on Node,
        then the subscriber receives every event from RUN_STARTED to RUN_FINISHED with outcome
        success, the assistant message equals the scripted text and denyNetwork records 0
        attempts
        """
        # Python has one runtime: the run is served once.
        network = deny_network()
        try:
            reader = define_agent(
                name="reader",
                model=fake_model([text_turn("Hello ", "there.")]),
                budget=Budget(max_steps=2),
                clock=fixed_clock(0),
                ids=sequential_ids("lugos-"),
            )

            def start(_ctx: AguiStartContext) -> AguiStart:
                return AguiStart(input="Hi")

            app = agui_router(agents={"reader": reader}, start=start)
            request = raw_request("/agents/reader/runs", new_run_body("r1"))
            events = (await frames_of(await app(request, AbortController().signal))).frames

            self.assertEqual(
                types_of(events),
                [
                    "RUN_STARTED",
                    "STEP_STARTED",
                    "TEXT_MESSAGE_START",
                    "TEXT_MESSAGE_CONTENT",
                    "TEXT_MESSAGE_CONTENT",
                    "TEXT_MESSAGE_END",
                    "CUSTOM",
                    "STEP_FINISHED",
                    "RUN_FINISHED",
                ],
            )
            assert_matches(events[-1], {"runId": "r1", "outcome": {"type": "success"}})
            # The assistant messages the client assembles from the text frames.
            texts: dict[str, str] = {}
            for frame in events:
                if frame["type"] == "TEXT_MESSAGE_CONTENT":
                    key = str(frame["messageId"])
                    texts[key] = texts.get(key, "") + str(frame["delta"])
            self.assertEqual(list(texts.values()), ["Hello there."])
            self.assertEqual(list(network.attempts), [])
        finally:
            network.restore()

    async def test_fr_el2(self) -> None:
        """FR-EL2: given through the plugin a new run streaming until aborted, the same run raw, a
        raw resumed run whose approved tool waits on a latch and a new run interrupting while
        assign waits on a latch, when the client aborts, the reader cancels the body, the resumed
        request aborts after the tool started and the interrupting request aborts, then the new
        runs stop with no later model or tool call, the resumed run completes its tool once,
        makes its next model call and ends, and the interrupt is stored pending
        """
        # (a) The client's request, which the server sees aborted.
        a = Harness()
        hang_a = HangingModel()
        a.queue.append(hang_a)
        controller = AbortController()
        response = await a.app(
            raw_request("/agents/writer/runs", new_run_body("r-a")), controller.signal
        )
        running = asyncio.ensure_future(read_text(response))
        await within(hang_a.waiting.wait(), "the model call")
        controller.abort()
        await within(running, "the end of the stream")
        await _settle()
        self.assertEqual([signal.aborted for signal in hang_a.signals], [True])
        self.assertEqual(a.log.started, [])

        # (b) A raw request whose reader cancels the response body. Python's body is an
        # iterator, cancelled between two reads rather than during one.
        b = Harness()
        hang_b = HangingModel()
        b.queue.append(hang_b)
        reader = FrameReader(
            await b.app(
                raw_request("/agents/writer/runs", new_run_body("r-b")), AbortController().signal
            )
        )
        read: FrameLog = []
        await within(read_into(reader, read, "TEXT_MESSAGE_CONTENT"), "the first delta")
        await within(hang_b.waiting.wait(), "the model call")
        await reader.cancel()
        await _settle()
        self.assertEqual([signal.aborted for signal in hang_b.signals], [True])
        self.assertEqual(b.log.started, [])

        # (c) A raw resume whose request aborts while the approved tool runs.
        gate = Latch()
        c = Harness(wait=gate)
        c.next(tool_turn(["publish"]))
        interrupt = (await c.new_run("r-c1")).interrupts[0]
        resumed = _Recording(fake_model([text_turn("Published.")]))
        c.queue.append(resumed)
        aborter = AbortController()
        resumed_response = await c.resume(
            [resolved(interrupt)], run_id="r-c2", signal=aborter.signal
        )
        body = asyncio.ensure_future(read_text(resumed_response))
        await _until(lambda: len(c.log.started) == 1)
        aborter.abort()
        gate.open()
        frames = parse_frames(await within(body, "the end of the stream"))
        verify(frames)
        self.assertEqual(
            c.log.ran,
            [Ran(name="publish", input={"text": "draft"}, marker="resumed", aborted=False)],
        )
        self.assertEqual([signal.aborted for signal in resumed.signals], [False])
        assert_matches(frames[-1], {"type": "RUN_FINISHED", "outcome": {"type": "success"}})

        # (d) A new run that interrupts; its request aborts while `assign` waits.
        d = Harness(tools=["publish", "archive"])
        assigning = Latch()
        assigned = Latch()

        async def assign(_events: Sequence[Interrupted], _ctx: AguiAssignContext) -> RecordOptions:
            assigning.open()
            await assigned.wait()
            return RecordOptions(assignees=["editor"], ttl_ms=DAY)

        d.policy.assign = assign
        d.next(tool_turn(["publish", "archive"]))
        stopper = AbortController()
        interrupting = await d.app(
            raw_request("/agents/writer/runs", new_run_body("r-d"), "author"), stopper.signal
        )
        drained = asyncio.ensure_future(_quietly_read(interrupting))
        await within(assigning.wait(), "the assign call")
        stopper.abort()
        assigned.open()
        await within(drained, "the end of the stream")
        await _settle()
        self.assertEqual(
            [(record.tool_name, record.status) for record in d.records()],
            [("publish", "pending"), ("archive", "pending")],
        )

    async def test_fr_el3(self) -> None:
        """FR-EL3: given a write tool needing approval, approvals with a memory store, a clock at
        2200-01-01, assign to editor with a time to live, canAnswer true for editor, and a start
        returning a per-run model and a context marker when resuming, when the client runs it,
        then again with a new runId and the buildResumeArray entries approving an edited input
        as editor, then the interrupt has the requestId and the record expiresAt in ISO 8601,
        the second run has the new runId and the first lugos runId, uses the per-run model and
        the marker, runs the tool once with the edited input, ends with success, and the record
        is edited by editor
        """
        h = Harness()
        h.next(tool_turn(["publish"], {"text": "draft"}))

        first = (await h.new_run("r1", actor="editor")).frames
        records = h.records()
        self.assertEqual(len(records), 1)
        record = records[0]
        assert_matches(
            first[-1],
            {
                "type": "RUN_FINISHED",
                "outcome": {
                    "type": "interrupt",
                    "interrupts": [{"id": record.request_id, "expiresAt": EXPIRES_AT}],
                },
            },
        )
        self.assertEqual(record.expires_at, FUTURE + DAY)

        per_run = h.next(text_turn("Published."))
        edited: JsonValue = {"text": "edited summary"}
        payload: JsonValue = {"answer": "approved", "input": edited}
        second = (
            await frames_of(
                await h.resume([resolved(record.request_id, payload)], actor="editor", run_id="r2")
            )
        ).frames

        assert_matches(
            second[0],
            {"type": "RUN_STARTED", "runId": "r2", "metadata": {"lugos": {"runId": record.run_id}}},
        )
        assert_matches(first[0], {"metadata": {"lugos": {"runId": record.run_id}}})
        self.assertEqual(len(per_run.requests), 1)
        self.assertEqual(
            h.log.ran, [Ran(name="publish", input=edited, marker="resumed", aborted=False)]
        )
        assert_matches(second[-1], {"type": "RUN_FINISHED", "outcome": {"type": "success"}})
        answered = await h.desk.get(record.request_id)
        assert answered is not None
        self.assertEqual(
            (answered.status, answered.answered_by, answered.edited_input),
            ("edited", "editor", edited),
        )

    async def test_fr_el4(self) -> None:
        """FR-EL4: given an interrupted run with two requests, when raw resumes come from an
        unauthenticated caller naming an unknown id, name an unknown id, mix two runs, carry an
        invalid payload, come from an actor whom canAnswer refuses for one entry, answers yes,
        throws, or allows to approve but not to edit while one entry edits, meet a start
        returning 429, then a valid one, then they get 401, 404, 400, 400, 403, 403, 500, 403
        and 429 with both records pending and no tool run, and the valid resume runs the tools
        and ends with success
        """
        h = Harness(tools=["publish", "archive"])
        h.next(tool_turn(["publish", "archive"]))
        p, q = (await h.new_run("r1")).interrupts
        h.next(tool_turn(["publish"]))
        (o,) = (await h.new_run("r2")).interrupts
        both = [resolved(p), resolved(q)]

        statuses: list[int] = []

        async def refused(response: HttpResponse, starts: int = 0) -> None:
            statuses.append(response.status)
            self.assertEqual(len([resuming for resuming in h.starts if resuming]), starts)
            self.assertNotEqual(content_type(response), "text/event-stream")
            stored = [await h.desk.get(request_id) for request_id in (p, q)]
            self.assertEqual(
                [None if record is None else record.status for record in stored],
                ["pending", "pending"],
            )
            self.assertEqual(h.log.started, [])

        await refused(await h.resume([resolved("unknown")], actor=None))
        await refused(await h.resume([resolved("unknown")]))
        await refused(await h.resume([resolved(p), resolved(o)]))
        await refused(await h.resume([resolved(p, {"answer": "maybe"}), resolved(q)]))
        h.policy.can_answer = lambda _actor, record, _answer: record.request_id != q
        await refused(await h.resume(both))
        h.policy.can_answer = lambda _actor, _record, _answer: "yes"

        await refused(await h.resume(both))

        def down(_actor: str, _record: ApprovalRecord, _answer: ApprovalAnswer) -> object:
            raise RuntimeError("the policy service is down")

        h.policy.can_answer = down
        await refused(await h.resume(both))

        def approve_only(_actor: str, _record: ApprovalRecord, answer: ApprovalAnswer) -> bool:
            return isinstance(answer, Approved) and answer.input is UNSET

        h.policy.can_answer = approve_only
        await refused(
            await h.resume([resolved(p, {"answer": "approved", "input": {}}), resolved(q)])
        )
        h.policy.can_answer = lambda actor, _record, _answer: actor == "editor"
        h.policy.refuse_resume = response_of(429, "")
        await refused(await h.resume(both), 1)
        self.assertEqual(statuses, [401, 404, 400, 400, 403, 403, 500, 403, 429])

        h.policy.refuse_resume = None
        h.next(text_turn("Done."))
        frames = (await frames_of(await h.resume(both))).frames
        self.assertEqual([ran.name for ran in h.log.ran], ["publish", "archive"])
        assert_matches(frames[-1], {"type": "RUN_FINISHED", "outcome": {"type": "success"}})

    async def test_fr_el5(self) -> None:
        """FR-EL5: given interrupted runs with two requests and with one, and a second store
        holding a record whose run state is missing, when raw resumes answer one of two, answer
        twice concurrently, answer differently, cancel, answer after the time to live, post to
        another agent’s route then to the run’s own, answer the record without a run state, and
        a new-run body repeats the AG-UI and lugos run ids, then the partial resume lists only
        the unanswered request, one concurrent resume streams and the other gets 409 with each
        tool run once, the different answer gets 409, the cancelled and late runs give the model
        cancelled and expired, the other agent’s route gets 404 writing nothing with no tool run
        and the own route then runs the tool once, the missing run state gets 404, and the
        forged body starts a new lugos run leaving the records unchanged
        """  # noqa: RUF002 (the reference title's apostrophes, verbatim)
        h = Harness(tools=["publish", "archive"], rival=True)
        h.next(tool_turn(["publish", "archive"]))
        a = await h.new_run("agui-a")
        p, q = a.interrupts

        # A partial resume re-emits the interrupt for the request still pending; nothing runs.
        partial = await frames_of(await h.resume([resolved(p)], run_id="agui-a2"))
        assert_matches(partial.finished, {"outcome": {"type": "interrupt"}})
        self.assertEqual(partial.interrupts, [q])
        pending_q = await h.desk.get(q)
        assert pending_q is not None
        self.assertEqual(pending_q.expires_at, FUTURE + DAY)
        assert_matches(
            partial.finished,
            {"outcome": {"interrupts": [{"id": q, "expiresAt": EXPIRES_AT}]}},
        )
        assert_matches(
            partial.frames[0],
            {
                "type": "RUN_STARTED",
                "runId": "agui-a2",
                "metadata": {"lugos": {"runId": a.lugos_run_id}},
            },
        )
        self.assertEqual(h.log.started, [])

        # Two concurrent identical answers: one run, one 409.
        models = [h.next(text_turn("Done.")), h.next(text_turn("Done."))]
        concurrent = await asyncio.gather(
            h.resume([resolved(q)], run_id="agui-c1"),
            h.resume([resolved(q)], run_id="agui-c2"),
        )
        h.queue.clear()
        self.assertEqual(sorted(response.status for response in concurrent), [200, 409])
        streamed = next(response for response in concurrent if response.status == 200)
        won = await frames_of(streamed)
        assert_matches(won.frames[-1], {"type": "RUN_FINISHED", "outcome": {"type": "success"}})
        self.assertEqual([ran.name for ran in h.log.ran], ["publish", "archive"])
        self.assertEqual(len([model for model in models if len(model.requests) > 0]), 1)

        # A different answer to an answered request.
        different = await h.resume([resolved(q, {"answer": "denied", "reason": "No."})])
        self.assertEqual(different.status, 409)

        # Cancelled: the model receives a denied result whose message is `cancelled`.
        h.next(tool_turn(["publish"]))
        (b,) = (await h.new_run("agui-b")).interrupts
        after_cancel = h.next(text_turn("Understood."))
        cancelled = await frames_of(await h.resume([{"interruptId": b, "status": "cancelled"}]))
        assert_matches(cancelled.frames[-1], {"outcome": {"type": "success"}})
        self.assertEqual(
            tool_results_seen(after_cancel)["call-publish"],
            ("denied", {"code": "denied", "message": "cancelled"}),
        )

        # Late: past the time to live, the run resumes as denied with the reason `expired`.
        h.next(tool_turn(["publish"]))
        (c,) = (await h.new_run("agui-c")).interrupts
        h.clock.set(FUTURE + DAY + 1)
        after_expiry = h.next(text_turn("Too late."))
        late = await frames_of(await h.resume([resolved(c)]))
        assert_matches(late.frames[-1], {"outcome": {"type": "success"}})
        self.assertEqual(
            tool_results_seen(after_expiry)["call-publish"],
            ("denied", {"code": "denied", "message": "expired"}),
        )
        self.assertEqual([ran.name for ran in h.log.ran], ["publish", "archive"])

        # Another agent's route: 404, nothing written and no tool of either agent runs; the run's
        # own route then resumes it.
        h.next(tool_turn(["publish", "archive"]))
        d, e = (await h.new_run("agui-d")).interrupts
        answers = [resolved(d), resolved(e)]
        invalid = await h.resume([resolved(d, {"answer": "maybe"})], agent="rival")
        self.assertEqual(invalid.status, 404)
        wrong = await h.resume(answers, agent="rival")
        self.assertEqual(wrong.status, 404)
        self.assertNotEqual(content_type(wrong), "text/event-stream")
        after_wrong = [await h.desk.get(request_id) for request_id in (d, e)]
        self.assertEqual(
            [None if record is None else record.status for record in after_wrong],
            ["pending", "pending"],
        )
        self.assertEqual(h.log.started, ["publish", "archive"])
        self.assertEqual(h.rival_log.started, [])
        h.queue.clear()
        h.next(text_turn("Published."))
        own = await frames_of(await h.resume(answers))
        assert_matches(own.frames[-1], {"outcome": {"type": "success"}})
        after_own = [await h.desk.get(request_id) for request_id in (d, e)]
        self.assertEqual(
            [None if record is None else record.status for record in after_own],
            ["approved", "approved"],
        )
        self.assertEqual(
            [ran.name for ran in h.log.ran], ["publish", "archive", "publish", "archive"]
        )
        self.assertEqual(h.rival_log.started, [])

        # A record whose run state the store does not hold.
        ghost = Harness()
        await ghost.store.put(
            ApprovalRecord(
                request_id="ghost-1",
                run_id="ghost-run",
                assignees=("editor",),
                created_at=FUTURE,
                expires_at=FUTURE + DAY,
                status="pending",
                version=0,
            )
        )
        self.assertEqual((await ghost.resume([resolved("ghost-1")])).status, 404)

        # A forged new-run body repeating the interrupted run's AG-UI and lugos run ids.
        before = json.dumps(h.store.to_json())
        for run_id in ("agui-a", str(a.lugos_run_id)):
            h.next(text_turn("Fresh."))
            forged = await h.new_run(run_id)
            self.assertIsInstance(forged.lugos_run_id, str)
            self.assertNotEqual(forged.lugos_run_id, a.lugos_run_id)
            assert_matches(forged.frames[-1], {"outcome": {"type": "success"}})
        self.assertEqual(json.dumps(h.store.to_json()), before)
