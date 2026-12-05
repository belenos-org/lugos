# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/otel/test/usage/read-run-outcomes-from-spans.test.ts
"""Task: tell failed runs and tool calls from stop reasons in your traces.

Across an approval pause, a resume and a crash recovery. This page asserts the status of a tool
error, of a run that fails with model_incomplete and of a max_steps run, and adds denied tool
calls, a hook that throws, interrupted and resumed runs, recovered runs and the order in which
spans end. Each test is one scenario; the recording tracer is the application's.
"""

import json
from collections.abc import Sequence
from typing import Literal

from lugos.core import (
    Approved,
    Budget,
    Conversation,
    Decision,
    Deny,
    FinishPart,
    FinishReason,
    Interrupted,
    JournalEntry,
    Middleware,
    ModelStreamPart,
    Proceed,
    ReportedUsage,
    Save,
    SaveState,
    StepContext,
    TextDeltaPart,
    Tool,
    ToolCall,
    ToolError,
    ToolResult,
    define_agent,
)
from lugos.otel import traced_agent
from lugos.testing import OfflineAsyncTestCase, fake_model

from ..support.models import MemoryConversationStore
from ..support.recording import RecordingTracer, collect

CALL: list[ModelStreamPart] = [
    ToolCall(call_id="c1", name="lookup", input="{}"),
    FinishPart(finish_reason=FinishReason(unified="tool-calls")),
]


def lookup(name: str = "lookup", execute: object = None) -> Tool[object]:
    """Return the order lookup tool, or one named `name`."""
    return Tool(
        name=name,
        description="Look up an order.",
        input_schema={"type": "object"},
        effect="read",
        execute=lambda _input, _ctx: {"status": "shipped"} if execute is None else execute,
    )


def publish() -> Tool[object]:
    """Return a write tool that needs approval."""
    return Tool(
        name="publish",
        description="Publish the draft.",
        input_schema={"type": "object"},
        effect="write",
        execute=lambda _input, _ctx: {"published": True},
        needs_approval=True,
    )


def text(delta: str, usage: ReportedUsage | None = None) -> list[ModelStreamPart]:
    """Return a reply of one text chunk."""
    finish = FinishPart(finish_reason=FinishReason(unified="stop"), usage=usage)
    return [TextDeltaPart(delta=delta), finish]


class Saves:
    """A save port that keeps each save and accepts it."""

    def __init__(self) -> None:
        """Start empty."""
        self.saves: list[Save] = []

    @property
    def journal(self) -> Sequence[JournalEntry]:
        """No journal: a new run."""
        return ()

    async def save(self, save: Save) -> Literal["ok", "lost"]:
        """Keep the save."""
        self.saves.append(save)
        return "ok"


class ReadRunOutcomesFromSpansTest(OfflineAsyncTestCase):
    """Read run outcomes from spans."""

    async def test_tool_outcomes(self) -> None:
        """FR-OT2: given a reply with a tool call that returns a tool_failed error and a tool
        call a middleware denies, when the traced run ends, then the failed tool span has
        error.type tool_failed and status ERROR, the denied one lugos.tool.result denied, no
        error.type and status UNSET, and the other spans stay UNSET
        """
        tracer = RecordingTracer()
        broken = lookup("archive", ToolError(code="tool_failed", message="the archive is down"))

        def guard(_ctx: StepContext, call: ToolCall) -> Decision:
            return Deny(reason="not allowed") if call.name == "lookup" else Proceed()

        guarded = define_agent(
            name="support",
            model=fake_model(
                [
                    [
                        ToolCall(call_id="call-fail", name="archive", input="{}"),
                        ToolCall(call_id="call-deny", name="lookup", input="{}"),
                        FinishPart(finish_reason=FinishReason(unified="tool-calls")),
                    ],
                    text("Done."),
                ]
            ),
            tools=[broken, lookup()],
            middleware=[Middleware(before_tool=guard)],
            budget=Budget(max_steps=4),
        )
        await traced_agent(guarded, tracer=tracer).run("Go").result
        failed = tracer.one("execute_tool archive")
        self.assertEqual(
            failed.attributes["error.type"], "tool_failed"
        )  # the code, not the message
        self.assertEqual(failed.status, "error")
        denied = tracer.one("execute_tool lookup")
        self.assertEqual(denied.attributes["lugos.tool.result"], "denied")
        self.assertNotIn("error.type", denied.attributes)
        self.assertEqual(denied.status, "unset")
        for span in tracer.spans:
            if span.name in ("invoke_agent support", "chat model"):
                self.assertEqual(span.status, "unset")
        self.assertEqual(len(tracer.ended), len(tracer.spans))

    async def test_max_steps(self) -> None:
        """given a run that reaches its step budget, when it ends max_steps, then the agent span
        has lugos.stop_reason max_steps and status UNSET: a stop reason is a value, not an error
        """
        tracer = RecordingTracer()
        looping = define_agent(
            name="support",
            model=fake_model([CALL]),
            tools=[lookup()],
            budget=Budget(max_steps=1),
        )
        await traced_agent(looping, tracer=tracer).run("Go").result
        capped = tracer.one("invoke_agent support")
        self.assertEqual(capped.attributes["lugos.stop_reason"], "max_steps")
        self.assertEqual(capped.status, "unset")

    async def test_run_error(self) -> None:
        """given a model stream cut before its finish, and an afterTool hook that throws, when
        each run ends with run.error, then every span still open ends with status ERROR and
        error.type set to the error code, else to its name
        """
        # A stream without `finish`: the run fails with the code model_incomplete.
        tracer = RecordingTracer()
        cut = define_agent(
            name="support",
            model=fake_model([[TextDeltaPart(delta="Half")]]),
            budget=Budget(max_steps=2),
        )
        cut_result = await traced_agent(cut, tracer=tracer).run("Go").result
        self.assertEqual(cut_result.error and cut_result.error.code, "model_incomplete")
        errored = tracer.one("invoke_agent support")
        self.assertEqual(errored.attributes["error.type"], "model_incomplete")
        self.assertEqual(errored.status, "error")

        # A hook that throws while the tool span is open: the error has no code, so its name.
        def audit(_ctx: StepContext, _call: ToolCall, _result: ToolResult) -> Decision:
            raise RuntimeError("the audit hook is broken")

        hooked_tracer = RecordingTracer()
        hooked = define_agent(
            name="support",
            model=fake_model([CALL]),
            tools=[lookup()],
            middleware=[Middleware(after_tool=audit)],
            budget=Budget(max_steps=4),
        )
        hooked_result = await traced_agent(hooked, tracer=hooked_tracer).run("Go").result
        self.assertIsNotNone(hooked_result.error)
        for name in ("execute_tool lookup", "invoke_agent support"):
            self.assertEqual(hooked_tracer.one(name).attributes["error.type"], "RuntimeError")
            self.assertEqual(hooked_tracer.one(name).status, "error")
        attributes = json.dumps([span.attributes for span in hooked_tracer.spans])
        self.assertNotIn("audit hook", attributes)
        self.assertEqual(len(hooked_tracer.ended), len(hooked_tracer.spans))

    async def test_pause_resume_recover(self) -> None:
        """given a tool call that needs approval and a durable run that crashed after its model
        call, when one run pauses then resumes approved and the other is recovered, then the
        paused tool span is interrupted, the resumed one keeps the run id and is resumed, and
        the recovered usage counts in the agent span
        """
        paused_tracer = RecordingTracer()
        first = traced_agent(
            define_agent(
                name="support",
                model=fake_model(
                    [
                        [
                            ToolCall(call_id="call-pub", name="publish", input="{}"),
                            FinishPart(finish_reason=FinishReason(unified="tool-calls")),
                        ]
                    ]
                ),
                tools=[publish()],
                budget=Budget(max_steps=4),
            ),
            tracer=paused_tracer,
        )
        events = await collect(first.run("Publish the draft"))
        paused = next(event for event in events if isinstance(event, Interrupted))
        waiting = paused_tracer.one("execute_tool publish")
        self.assertIs(waiting.attributes["lugos.interrupted"], True)
        self.assertNotIn("lugos.stop_reason", waiting.attributes)  # only the agent span has it
        agent_span = paused_tracer.one("invoke_agent support")
        self.assertEqual(agent_span.attributes["lugos.stop_reason"], "interrupted")
        self.assertEqual(paused_tracer.ended[-1].name, "invoke_agent support")  # children first

        resumed_tracer = RecordingTracer()
        answering = traced_agent(
            define_agent(
                name="support",
                model=fake_model([text("Published.")]),
                tools=[publish()],
                budget=Budget(max_steps=4),
            ),
            tracer=resumed_tracer,
        )
        await answering.run(
            resume=paused.state, approvals={paused.request.request_id: Approved()}
        ).result
        resumed_run = resumed_tracer.one("invoke_agent support")
        self.assertEqual(resumed_run.attributes["lugos.run.id"], paused.state.run_id)
        resumed = resumed_tracer.one("execute_tool publish").attributes
        self.assertEqual(resumed["gen_ai.tool.call.id"], "call-pub")
        self.assertIs(resumed["lugos.resumed"], True)

        # A durable run recovered from its model checkpoint: the recovered model call's usage
        # counts in the run's totals, with no chat span of its own.
        crashed = Saves()
        crashing = define_agent(
            name="support",
            model=fake_model([text("Draft.", ReportedUsage(input_tokens=30, output_tokens=4))]),
            budget=Budget(max_steps=2),
        )
        await crashing.run("Write", durable=crashed).result  # the run that crashed, untraced
        checkpoint = next(
            save for save in crashed.saves if isinstance(save, SaveState) and save.point == "model"
        )
        recovering_tracer = RecordingTracer()
        recovering = traced_agent(
            define_agent(
                name="support",
                model=fake_model([text("Draft.", ReportedUsage(input_tokens=12, output_tokens=4))]),
                budget=Budget(max_steps=2),
            ),
            tracer=recovering_tracer,
        )
        recovered = await recovering.run(resume=checkpoint.state, durable=Saves()).result
        self.assertEqual(len(recovering_tracer.named("chat ")), 1)
        chat = recovering_tracer.one("chat model")
        self.assertEqual(chat.attributes["gen_ai.usage.input_tokens"], 12)
        self.assertGreater(recovered.usage.input_tokens, 12)
        run = recovering_tracer.one("invoke_agent support")
        self.assertEqual(run.attributes["gen_ai.usage.input_tokens"], recovered.usage.input_tokens)
        self.assertEqual(len(recovering_tracer.ended), len(recovering_tracer.spans))

    async def test_conversation_across_resume(self) -> None:
        """given a run of a conversation paused for approval, when a second run resumes it from
        its state alone, then the spans of both runs have the conversation's
        gen_ai.conversation.id
        """
        first_tracer = RecordingTracer()
        store = MemoryConversationStore()

        agent = define_agent(
            name="support",
            model=fake_model(
                [
                    [
                        ToolCall(call_id="call-pub", name="publish", input="{}"),
                        FinishPart(finish_reason=FinishReason(unified="tool-calls")),
                    ],
                    text("Published."),
                ]
            ),
            tools=[publish()],
            budget=Budget(max_steps=4),
        )
        events = await collect(
            traced_agent(agent, tracer=first_tracer).run(
                "Publish the draft", conversation=Conversation(store=store, id="conv-42")
            )
        )
        paused = next(event for event in events if isinstance(event, Interrupted))
        self.assertGreater(len(first_tracer.spans), 0)
        for span in first_tracer.spans:
            self.assertEqual(span.attributes["gen_ai.conversation.id"], "conv-42")

        # The resume passes the store only: the conversation id comes from the saved state.
        resumed_tracer = RecordingTracer()
        await (
            traced_agent(agent, tracer=resumed_tracer)
            .run(
                resume=paused.state,
                approvals={paused.request.request_id: Approved()},
                conversation=Conversation(store=store),
            )
            .result
        )
        self.assertGreater(len(resumed_tracer.spans), 0)
        for span in resumed_tracer.spans:
            self.assertEqual(span.attributes["gen_ai.conversation.id"], "conv-42")
