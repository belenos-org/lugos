# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/core/test/usage/make-a-run-durable.test.ts
"""Make a run durable.

Task: survive a crash. A durable run hands each save point to a SavePort the application
supplies (here an in-memory record; lugos-hitl provides one over a RunStore): checkpoints of
its state, a journal entry before and after each write or external tool call, and its end. After
a crash, the run resumes from its last checkpoint with the journal, so that a tool call with a
saved outcome never runs twice, and one that may have run asks a human first.
Guide: packages/core/README.md, API surface, `RunOptions.durable`, `Tool.idempotent`,
`ToolContext.idempotencyKey`.
"""

import json
from collections.abc import AsyncIterable, AsyncIterator, Callable, Sequence
from typing import Literal

from lugos.core import (
    AbortSignal,
    Agent,
    AgentEvent,
    Approved,
    Budget,
    CheckpointPoint,
    Denied,
    FinishPart,
    FinishReason,
    Interrupted,
    JournalEntry,
    JsonValue,
    LugosConfigError,
    ModelPort,
    ModelRequest,
    ModelStreamPart,
    OutcomeUnknown,
    ReportedUsage,
    Returned,
    RunFinished,
    Save,
    SaveEnd,
    SaveEntry,
    SavePort,
    SaveState,
    SerializableError,
    SerializedRunState,
    StepStarted,
    StopEnd,
    TextDeltaPart,
    Tool,
    ToolCall,
    ToolContext,
    ToolMessage,
    Usage,
    UsageReported,
    define_agent,
    request_byte_length,
    run_state_from_json,
    run_state_to_json,
)
from lugos.testing import OfflineAsyncTestCase


class ScriptedModel:
    """A model port that answers each model call with the next scripted turn."""

    def __init__(self, turns: Sequence[Sequence[ModelStreamPart]]) -> None:
        """Keep the turns and record every request."""
        self.id = "test:scripted"
        self.requests: list[ModelRequest] = []
        self._turns = turns

    async def stream(
        self, request: ModelRequest, signal: AbortSignal
    ) -> AsyncIterator[ModelStreamPart]:
        """Yield the parts of the next turn."""
        self.requests.append(request)
        if len(self.requests) > len(self._turns):
            raise RuntimeError(f"no scripted turn for model call {len(self.requests)}")
        for part in self._turns[len(self.requests) - 1]:
            yield part


class SequentialIds:
    """Ids `<prefix>1`, `<prefix>2`, …"""

    def __init__(self, prefix: str) -> None:
        """Start the count at zero."""
        self._prefix = prefix
        self._count = 0

    def next(self) -> str:
        """Return the next id."""
        self._count += 1
        return f"{self._prefix}{self._count}"


SaveAnswer = Literal["ok", "lost", "throw"]


class MemoryRecord:
    """The application's run record behind a SavePort: in memory here, a database row in reality."""

    def __init__(
        self,
        journal: Sequence[JournalEntry] = (),
        answer: Callable[[Save], SaveAnswer] = lambda save: "ok",
    ) -> None:
        """Start with the given journal and no save."""
        self._journal = tuple(journal)
        self._answer = answer
        self.saves: list[Save] = []

    @property
    def journal(self) -> Sequence[JournalEntry]:
        """The journal the run starts with."""
        return self._journal

    async def save(self, save: Save) -> Literal["ok", "lost"]:
        """Record the save and answer it, or raise."""
        self.saves.append(save)
        kind = self._answer(save)
        if kind == "throw":
            raise RuntimeError("the database is down")
        return kind

    def checkpoint(self, point: CheckpointPoint) -> SerializedRunState:
        """Return the first checkpoint saved at `point` (step 1's), as a recovery reads it back."""
        found = next(
            (save for save in self.saves if isinstance(save, SaveState) and save.point == point),
            None,
        )
        if found is None:
            raise RuntimeError(f"no {point} checkpoint")
        return run_state_from_json(json.loads(json.dumps(run_state_to_json(found.state))))


LOOKUP_AND_PUBLISH: list[ModelStreamPart] = [
    ToolCall(call_id="c1", name="lookup", input="{}"),
    ToolCall(call_id="c2", name="publish", input='{"post":"hello"}'),
    FinishPart(
        finish_reason=FinishReason(unified="tool-calls"),
        usage=ReportedUsage(input_tokens=10, output_tokens=5),
    ),
]


def say(text: str) -> list[ModelStreamPart]:
    """Return a reply that says `text`."""
    return [
        TextDeltaPart(delta=text),
        FinishPart(
            finish_reason=FinishReason(unified="stop"),
            usage=ReportedUsage(input_tokens=10, output_tokens=5),
        ),
    ]


class Blog:
    """A blog agent: lookup reads; publish writes and forwards its idempotency key to the service.

    The key would be sent, for example, as an Idempotency-Key header.
    """

    def __init__(
        self,
        turns: Sequence[Sequence[ModelStreamPart]],
        idempotent: bool = False,
        effect: Literal["write", "external"] = "write",
    ) -> None:
        """Define the agent over a scripted model."""
        self.published: list[str] = []

        def publish(input: JsonValue, ctx: ToolContext) -> JsonValue:
            self.published.append(ctx.idempotency_key)  # e.g. sent as an Idempotency-Key header
            return {"url": "/posts/1"}

        lookup = Tool[JsonValue](
            name="lookup",
            description="Read the draft.",
            input_schema={"type": "object"},
            effect="read",
            execute=lambda input, ctx: {"draft": "hello"},
        )
        publisher = Tool[JsonValue](
            name="publish",
            description="Publish a post.",
            input_schema={"type": "object"},
            effect=effect,
            idempotent=idempotent,
            execute=publish,
        )
        self.model = ScriptedModel(turns)
        self.agent = define_agent(
            name="blog",
            model=self.model,
            tools=[lookup, publisher],
            budget=Budget(max_steps=4),
            ids=SequentialIds("blog-"),
        )


async def events_of(run: AsyncIterable[AgentEvent]) -> list[AgentEvent]:
    """Return every event of a run."""
    return [event async for event in run]


class MakeARunDurableTest(OfflineAsyncTestCase):
    """Make a run durable."""

    async def test_save_points(self) -> None:
        """given a durable run with a read and a write tool, when it runs, then it saves
        checkpoints, a begin and a settle around the write call only, and its end; tools get
        runId:step:index as idempotency key
        """
        blog = Blog([LOOKUP_AND_PUBLISH, say("Published.")])
        record = MemoryRecord()
        # MemoryRecord has the members of the SavePort protocol: `journal` and `save`.
        port: SavePort = record

        result = await blog.agent.run("Publish my draft.", durable=port).result
        # An external tool (one that calls another service) is journaled the same way.
        external = Blog([LOOKUP_AND_PUBLISH, say("Published.")], effect="external")
        external_record = MemoryRecord()
        await external.agent.run("Publish my draft.", durable=external_record).result
        self.assertEqual(
            [save.point for save in external_record.saves], [save.point for save in record.saves]
        )

        self.assertEqual(result.stop_reason, "end")
        self.assertEqual(
            [save.point for save in record.saves],
            ["created", "model", "reply", "begin", "settle", "model", "reply", "end"],
        )
        self.assertEqual(blog.published, ["blog-1:1:1"])
        self.assertEqual(
            record.saves[3], SaveEntry(point="begin", entry=JournalEntry(key="blog-1:1:1"))
        )
        settle = record.saves[4]
        assert isinstance(settle, SaveEntry)
        self.assertEqual(settle.entry.outcome, Returned(value={"url": "/posts/1"}))
        for point in ("created", "model", "reply"):
            self.assertEqual(record.checkpoint(point).saved, point)
        last = record.saves[-1]
        assert isinstance(last, SaveEnd)
        self.assertEqual(last.end, StopEnd(stop_reason="end", output="Published."))

    async def test_saved_outcome_is_not_run_again(self) -> None:
        """given a crash after the reply checkpoint, with the journal holding the outcome of the
        write call, when the run resumes from the checkpoint, then publish does not run again and
        the model receives the saved outcome
        """
        original = Blog([LOOKUP_AND_PUBLISH, say("Published.")])
        first = MemoryRecord()
        await original.agent.run("Publish my draft.", durable=first).result
        journal = [
            save.entry
            for save in first.saves
            if isinstance(save, SaveEntry) and save.point == "settle"
        ]

        recovered = Blog([say("Published.")])
        again = MemoryRecord(journal)
        result = await recovered.agent.run(resume=first.checkpoint("reply"), durable=again).result

        self.assertEqual(result.stop_reason, "end")
        self.assertEqual(recovered.published, [])
        sent = recovered.model.requests[0].messages[-1]
        assert isinstance(sent, ToolMessage)
        self.assertEqual(len(sent.content), 2)
        self.assertEqual(sent.content[0].name, "lookup")
        self.assertEqual(
            (sent.content[1].name, sent.content[1].kind, sent.content[1].output),
            ("publish", "value", {"url": "/posts/1"}),
        )

    async def test_unknown_outcome_asks_a_human(self) -> None:
        """given a crash during the write call (its begin is journaled, not its outcome), when the
        run resumes, then it asks a human whether to retry: approved runs it once with the same key,
        denied tells the model tool_outcome_unknown
        """
        original = Blog([LOOKUP_AND_PUBLISH, say("Published.")])
        first = MemoryRecord()
        await original.agent.run("Publish my draft.", durable=first).result
        begun = [JournalEntry(key="blog-1:1:1")]
        checkpoint = first.checkpoint("reply")

        recovering = Blog([])
        events = await events_of(
            recovering.agent.run(resume=checkpoint, durable=MemoryRecord(begun))
        )
        asked = next((event for event in events if isinstance(event, Interrupted)), None)
        self.assertEqual(recovering.published, [])
        if asked is None:
            self.fail("no unknown-outcome request")
        request = asked.request
        self.assertEqual(request.reason, "publish may have run: its outcome is unknown")
        assert request.call is not None
        self.assertEqual((request.call.call_id, request.call.name), ("c2", "publish"))
        self.assertEqual(request.effect, "write")
        self.assertEqual(request.outcome_unknown, OutcomeUnknown(key="blog-1:1:1"))
        state = run_state_from_json(json.loads(json.dumps(run_state_to_json(asked.state))))
        request_id = request.request_id

        retried = Blog([say("Published.")])
        retry = MemoryRecord(begun)
        await retried.agent.run(
            resume=state, approvals={request_id: Approved()}, durable=retry
        ).result
        self.assertEqual(retried.published, ["blog-1:1:1"])
        self.assertEqual(
            next(save for save in retry.saves if save.point == "begin"),
            SaveEntry(point="begin", entry=JournalEntry(key="blog-1:1:1", attempt=request_id)),
        )

        refused = Blog([say("Not published.")])
        await refused.agent.run(
            resume=state,
            approvals={request_id: Denied(reason="check the site first")},
            durable=MemoryRecord(begun),
        ).result
        self.assertEqual(refused.published, [])
        sent = refused.model.requests[0].messages[-1]
        assert isinstance(sent, ToolMessage)
        self.assertEqual(len(sent.content), 2)
        self.assertEqual(
            (sent.content[1].name, sent.content[1].kind, sent.content[1].output),
            (
                "publish",
                "error",
                {"code": "tool_outcome_unknown", "message": "check the site first"},
            ),
        )

    async def test_idempotent_tool_runs_again(self) -> None:
        """given an idempotent write tool whose call may have run, when the run resumes, then it
        runs again with the same key without asking anyone
        """
        original = Blog([LOOKUP_AND_PUBLISH, say("Published.")], idempotent=True)
        first = MemoryRecord()
        await original.agent.run("Publish my draft.", durable=first).result

        recovered = Blog([say("Published.")], idempotent=True)
        events = await events_of(
            recovered.agent.run(
                resume=first.checkpoint("reply"),
                durable=MemoryRecord([JournalEntry(key="blog-1:1:1")]),
            )
        )

        self.assertFalse(any(isinstance(event, Interrupted) for event in events))
        self.assertEqual(recovered.published, ["blog-1:1:1"])
        last = events[-1]
        assert isinstance(last, RunFinished)
        self.assertEqual(last.stop_reason, "end")

    async def test_lost_model_call_is_charged(self) -> None:
        """given a crash during a model call, when the run resumes from its model checkpoint, then
        the lost model call is charged at its worst case but is not a step
        """
        original = ScriptedModel([say("Draft.")])

        def writer(model: ModelPort) -> Agent:
            return define_agent(
                name="writer", model=model, budget=Budget(max_steps=1), ids=SequentialIds("w-")
            )

        first = MemoryRecord()
        await writer(original).run("Write.", durable=first).result
        lost_request = original.requests[0]

        again = ScriptedModel([say("Draft.")])
        events = await events_of(
            writer(again).run(resume=first.checkpoint("model"), durable=MemoryRecord())
        )

        self.assertEqual(
            events[1:3],
            [
                UsageReported(
                    usage=Usage(
                        input_tokens=request_byte_length(lost_request),
                        output_tokens=0,
                        estimated=True,
                    )
                ),
                StepStarted(step=1),
            ],
        )
        self.assertEqual(len(again.requests), 1)
        last = events[-1]
        assert isinstance(last, RunFinished)
        self.assertEqual(last.stop_reason, "end")

    async def test_lost_or_failed_save(self) -> None:
        """given a save answered lost or a save that throws, when the run reaches it, then the run
        ends with run.error lease_lost or run_store_failed, a value; and a checkpoint resumes only
        with durable
        """

        def lose_model(save: Save) -> SaveAnswer:
            return "lost" if save.point == "model" else "ok"

        def throw_at_reply(save: Save) -> SaveAnswer:
            return "throw" if save.point == "reply" else "ok"

        lost = await Blog([say("Hi.")]).agent.run("Hi", durable=MemoryRecord([], lose_model)).result
        self.assertEqual(
            lost.error,
            SerializableError(
                name="LugosError", message="another execution holds the run", code="lease_lost"
            ),
        )

        down = await (
            Blog([say("Hi.")]).agent.run("Hi", durable=MemoryRecord([], throw_at_reply)).result
        )
        self.assertEqual(
            down.error,
            SerializableError(
                name="LugosError", message="the database is down", code="run_store_failed"
            ),
        )

        first = MemoryRecord()
        await Blog([say("Hi.")]).agent.run("Hi", durable=first).result
        with self.assertRaises(LugosConfigError):
            Blog([]).agent.run(resume=first.checkpoint("model"))
