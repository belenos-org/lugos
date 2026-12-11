# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/otel/test/acceptance/metrics.test.ts
"""FR-GOV21 to FR-GOV23 (ADR 0017, section 8): the GenAI metrics of `v0.1.0`.

They are recorded through the caller's `Meter` by a second fold over the events that the spans
already fold.
"""

from collections.abc import Mapping

from lugos.core import (
    Agent,
    Approved,
    Budget,
    Clock,
    Conversation,
    ErrorPart,
    FinishPart,
    FinishReason,
    Interrupted,
    JsonValue,
    LugosError,
    ModelPort,
    OutputSchema,
    PartialUsage,
    ReportedUsage,
    RunFailed,
    TextDelta,
    TextDeltaPart,
    Tool,
    ToolContext,
    ToolError,
    Valid,
    define_agent,
)
from lugos.otel import TracedAgent, traced_agent
from lugos.testing import OfflineAsyncTestCase, fake_model, fixed_clock, sequential_ids

from ..support.conventions import INSTRUMENTS
from ..support.models import MemoryConversationStore
from ..support.recording import (
    Call,
    Measured,
    RecordedSpan,
    RecordingMeter,
    RecordingTracer,
    agent_over,
    collect,
    reply,
    tool,
)

INFERENCE = {
    "gen_ai.operation.name": "chat",
    "gen_ai.provider.name": "prov",
    "gen_ai.request.model": "mod",
}
AGENT = {
    "gen_ai.operation.name": "invoke_agent",
    "gen_ai.agent.name": "reader",
    "gen_ai.request.model": "mod",
}
UNKNOWN = {"gen_ai.token.modality": "unknown"}
M = "gen_ai.client.inference."


def seconds(span: RecordedSpan) -> float:
    """Return a span's duration in seconds."""
    assert span.end is not None
    return (span.end - span.start) / 1e9


def ticking() -> Clock:
    """Return a clock that moves one millisecond per read."""
    return fixed_clock(1_000, 1)


def shape(tracer: RecordingTracer) -> list[JsonValue]:
    """Return the spans as data, ids aside, in start order."""
    return [
        {
            "name": span.name,
            "kind": span.kind,
            "attributes": dict(span.attributes),
            "start": span.start,
            "end": span.end,
            "status": span.status,
            "parent": None if span.parent is None else span.parent.name,
        }
        for span in tracer.spans
    ]


def measured(name: str, value: float, attributes: Mapping[str, str]) -> Measured:
    """Return a measurement."""
    return Measured(name=name, value=value, attributes=attributes)


class MetricsTest(OfflineAsyncTestCase):
    """FR-GOV21 to FR-GOV23 GenAI metrics."""

    async def test_instruments(self) -> None:
        """FR-GOV21: given a hand-written Meter, when tracedAgent(agent, { tracer, meter }) is
        called then two runs are made, and the same runs are traced without meter, then the 14
        instruments of v0.1.0 are created once at the call with their names, kinds, units and
        bucket advice, the runs create none, and the spans deep-equal those traced without meter
        """

        def scripted() -> Agent:
            return agent_over(
                fake_model(
                    [
                        reply(["Hi"], [Call(call_id="c1", name="lookup")]),
                        reply(["Done."]),
                        reply(["Again."]),
                    ],
                    id="prov:mod",
                ),
                tools=[tool("lookup")],
            )

        meter = RecordingMeter()
        with_meter = RecordingTracer()
        agent = traced_agent(scripted(), tracer=with_meter, meter=meter, clock=ticking())
        created = sorted(
            (each.name, each.kind, each.unit, None if each.buckets is None else list(each.buckets))
            for each in meter.created
        )
        self.assertEqual(len(meter.created), 14)
        self.assertEqual(created, sorted(INSTRUMENTS, key=lambda row: row[0]))

        await collect(agent.run("First"))
        await collect(agent.run("Second"))
        self.assertEqual(len(meter.created), 14)
        self.assertGreater(len(meter.measurements), 0)

        without_meter = RecordingTracer()
        plain = traced_agent(scripted(), tracer=without_meter, clock=ticking())
        await collect(plain.run("First"))
        await collect(plain.run("Second"))
        self.assertEqual(shape(without_meter), shape(with_meter))

    async def test_inference(self) -> None:
        """FR-GOV22: given the fake Meter, a clock that moves one millisecond per read, a model
        whose first step streams two deltas with exact usage and whose second step is estimated
        and calls a tool that reports usage, an agent with held text and a model call that fails
        with a provider error, when the runs are traced with meter, then the inference
        instruments follow the chat spans, only exact usage is measured, and each measurement's
        attribute keys are exactly the inference set
        """
        meter = RecordingMeter()
        tracer = RecordingTracer()
        usage = ReportedUsage(
            input_tokens=100,
            output_tokens=20,
            cached_input_tokens=30,
            cache_write_input_tokens=5,
            reasoning_tokens=7,
        )

        def reporting(_input: object, ctx: ToolContext) -> object:
            if ctx.report_usage is not None:
                ctx.report_usage(PartialUsage(input_tokens=900, output_tokens=90))
            return {"ok": True}

        model = fake_model(
            [
                reply(["Look", "ing."], [Call(call_id="c1", name="note")], usage),
                # No input count: the core charges a worst case, marked estimated.
                reply([], [Call(call_id="c2", name="lookup")], ReportedUsage(output_tokens=4)),
                reply([], [], ReportedUsage()),
            ],
            id="prov:mod",
        )
        agent = agent_over(model, tools=[tool("note"), tool("lookup", reporting)])
        await collect(
            traced_agent(agent, tracer=tracer, meter=meter, clock=ticking()).run("Find it.")
        )
        chats = tracer.named("chat ")
        self.assertEqual(len(chats), 3)

        durations = meter.of(f"{M}duration")
        self.assertEqual([each.value for each in durations], [seconds(chat) for chat in chats])
        first = chats[0]
        self.assertEqual(
            [each.value for each in meter.of(f"{M}time_to_first_chunk")],
            [first.attributes["gen_ai.response.time_to_first_chunk"]],
        )
        self.assertEqual([each.value for each in meter.of(f"{M}time_per_output_chunk")], [0.001])
        self.assertEqual([each.value for each in meter.of(f"{M}operation.input_tokens")], [100])
        self.assertEqual([each.value for each in meter.of(f"{M}operation.output_tokens")], [20])
        for name, value in (
            ("usage.input_tokens", 100),
            ("usage.output_tokens", 20),
            ("usage.cache_read.input_tokens", 30),
            ("usage.cache_write.input_tokens", 5),
        ):
            self.assertEqual(
                meter.of(f"{M}{name}"), [measured(f"{M}{name}", value, {**INFERENCE, **UNKNOWN})]
            )
        reasoning = f"{M}usage.reasoning.output_tokens"
        self.assertEqual(meter.of(reasoning), [measured(reasoning, 7, INFERENCE)])
        for each in meter.measurements:
            if each.name.startswith(M) and not each.name.startswith(f"{M}usage."):
                self.assertEqual(each.attributes, INFERENCE)

        # Held text: its deltas come after the chat span ended, so no chunk time is recorded.
        held = RecordingMeter()
        held_tracer = RecordingTracer()
        holding = agent_over(fake_model([reply(["Hel", "lo"])], id="prov:mod"), stream_text="held")
        held_events = await collect(
            traced_agent(holding, tracer=held_tracer, meter=held, clock=ticking()).run("Hi")
        )
        # The held text is emitted once the model call has ended, in one delta.
        deltas = [event.delta for event in held_events if isinstance(event, TextDelta)]
        self.assertEqual(deltas, ["Hello"])
        self.assertEqual(held.of(f"{M}time_to_first_chunk"), [])
        self.assertEqual(held.of(f"{M}time_per_output_chunk"), [])
        self.assertEqual(
            [each.value for each in held.of(f"{M}duration")],
            [seconds(held_tracer.one("chat mod"))],
        )

        # A failed model call: its duration carries error.type, and no token is measured.
        failed = RecordingMeter()
        failed_tracer = RecordingTracer()
        failing = agent_over(
            fake_model(
                [[ErrorPart(error=LugosError("provider_unavailable", "down"))]], id="prov:mod"
            )
        )
        await collect(
            traced_agent(failing, tracer=failed_tracer, meter=failed, clock=ticking()).run("Hi")
        )
        chat = failed_tracer.one("chat mod")
        self.assertEqual(
            failed.of(f"{M}duration"),
            [
                measured(
                    f"{M}duration",
                    seconds(chat),
                    {**INFERENCE, "error.type": "provider_unavailable"},
                )
            ],
        )
        self.assertEqual(chat.attributes["error.type"], "provider_unavailable")
        self.assertEqual(chat.status, "error")
        tokens = [
            each for each in failed.measurements if each.name.startswith(M) and "token" in each.name
        ]
        self.assertEqual(tokens, [])

        # A complete reply with exact usage, then a run-level failure: a reply that calls no tool
        # in tool-only mode (tool_call_missing), an answer that is not JSON (output_invalid). The
        # model call succeeded, as its span says: its tokens are measured and its duration has
        # no error.
        exact = ReportedUsage(input_tokens=100, output_tokens=20)

        def keep(value: JsonValue) -> Valid[JsonValue]:
            return Valid(value=value)

        output = OutputSchema(schema={"type": "object"}, validate=keep)

        def token_values(ran: RecordingMeter) -> list[list[float]]:
            names = ("operation.input_tokens", "operation.output_tokens", "usage.input_tokens")
            return [[each.value for each in ran.of(f"{M}{name}")] for name in names]

        for agent, code in (
            (
                define_agent(
                    name="reader",
                    budget=Budget(max_steps=5),
                    clock=fixed_clock(0),
                    ids=sequential_ids("lugos-"),
                    model=fake_model([reply(["No tool."], [], exact)], id="prov:mod"),
                    tools=[tool("done")],
                    end_on="done",
                ),
                "tool_call_missing",
            ),
            (
                define_agent(
                    name="reader",
                    budget=Budget(max_steps=5),
                    clock=fixed_clock(0),
                    ids=sequential_ids("lugos-"),
                    model=fake_model([reply(["Not JSON."], [], exact)], id="prov:mod"),
                    output=output,
                ),
                "output_invalid",
            ),
        ):
            ran = RecordingMeter()
            events = await collect(
                traced_agent(agent, tracer=RecordingTracer(), meter=ran, clock=ticking()).run("Hi")
            )
            last = events[-1]
            self.assertIsInstance(last, RunFailed)
            assert isinstance(last, RunFailed)
            self.assertEqual(last.error.code, code)
            self.assertEqual([each.attributes for each in ran.of(f"{M}duration")], [INFERENCE])
            self.assertEqual(token_values(ran), [[100], [20], [100]])

        # An incomplete reply with exact usage: the model call failed (model_incomplete on its
        # duration), and the tokens the provider counted are measured.
        incomplete = RecordingMeter()
        cut_short = fake_model(
            [
                [
                    TextDeltaPart(delta="Hal"),
                    FinishPart(finish_reason=FinishReason(unified="length"), usage=exact),
                ]
            ],
            id="prov:mod",
        )
        await collect(
            traced_agent(
                agent_over(cut_short), tracer=RecordingTracer(), meter=incomplete, clock=ticking()
            ).run("Hi")
        )
        self.assertEqual(
            [each.attributes for each in incomplete.of(f"{M}duration")],
            [{**INFERENCE, "error.type": "model_incomplete"}],
        )
        self.assertEqual(token_values(incomplete), [[100], [20], [100]])

    async def test_agent_and_tool(self) -> None:
        """FR-GOV23: given the fake Meter, a run of two steps and three tool calls one ending with
        an error result, a run ending with run.error, a run interrupted on an approved write tool
        and resumed, and run attributes, a conversation id and a run id holding markers, when the
        runs are traced with meter, then the agent and tool instruments follow the agent and tool
        spans and no measurement holds a marker
        """
        meter = RecordingMeter()
        tracer = RecordingTracer()

        def marker(_options: Mapping[str, object]) -> Mapping[str, str]:
            return {"app.tenant": "MARKER-attr"}

        def failing(_input: object, _ctx: ToolContext) -> object:
            return ToolError(code="tool_failed", message="broken")

        three = agent_over(
            fake_model(
                [
                    reply(
                        [],
                        [
                            Call(call_id="c1", name="first"),
                            Call(call_id="c2", name="second"),
                            Call(call_id="c3", name="fail"),
                        ],
                    ),
                    reply(["Done."]),
                ],
                id="prov:mod",
            ),
            tools=[tool("first"), tool("second"), tool("fail", failing)],
            ids_prefix="MARKER-run-",
        )
        conversation = Conversation(store=MemoryConversationStore(), id="MARKER-conv")
        traced = traced_agent(
            three, tracer=tracer, meter=meter, clock=ticking(), run_attributes=marker
        )
        await collect(traced.run("Go", conversation=conversation))
        agent_span = tracer.one("invoke_agent reader")
        self.assertEqual(
            meter.of("gen_ai.invoke_agent.duration"),
            [measured("gen_ai.invoke_agent.duration", seconds(agent_span), AGENT)],
        )
        self.assertEqual(
            meter.of("gen_ai.invoke_agent.inference_calls"),
            [measured("gen_ai.invoke_agent.inference_calls", 2, AGENT)],
        )
        self.assertEqual(
            meter.of("gen_ai.invoke_agent.tool_calls"),
            [measured("gen_ai.invoke_agent.tool_calls", 3, AGENT)],
        )

        def tool_set(name: str) -> dict[str, str]:
            labels = {"gen_ai.tool.name": name, "gen_ai.agent.name": "reader"}
            return {**labels, "error.type": "tool_failed"} if name == "fail" else labels

        self.assertEqual(
            meter.of("gen_ai.execute_tool.duration"),
            [
                measured(
                    "gen_ai.execute_tool.duration",
                    seconds(tracer.one(f"execute_tool {name}")),
                    tool_set(name),
                )
                for name in ("first", "second", "fail")
            ],
        )

        # A run that ends with run.error: a model stream cut before its finish.
        cut = RecordingMeter()
        cut_tracer = RecordingTracer()
        broken = agent_over(fake_model([[TextDeltaPart(delta="Half")]], id="prov:mod"))
        await collect(traced_agent(broken, tracer=cut_tracer, meter=cut, clock=ticking()).run("Go"))
        self.assertEqual(
            cut.of("gen_ai.invoke_agent.duration"),
            [
                measured(
                    "gen_ai.invoke_agent.duration",
                    seconds(cut_tracer.one("invoke_agent reader")),
                    {**AGENT, "error.type": "model_incomplete"},
                )
            ],
        )

        # A run paused on a write tool, then resumed approved: the resumed execution counts the
        # approved call in tool_calls and records no duration for it (its span is zero-length).
        paused = RecordingMeter()
        publish: Tool[object] = Tool(
            name="publish",
            description="The publish tool.",
            input_schema={"type": "object"},
            effect="write",
            execute=lambda _input, _ctx: {"ok": True},
            needs_approval=True,
        )

        def publisher(model: ModelPort) -> TracedAgent:
            return traced_agent(
                agent_over(model, tools=[publish], ids_prefix="MARKER-run-"),
                tracer=tracer,
                meter=paused,
                clock=ticking(),
                run_attributes=marker,
            )

        calling = fake_model([reply([], [Call(call_id="p1", name="publish")])], id="prov:mod")
        events = await collect(publisher(calling).run("Publish"))
        interrupt = next(event for event in events if isinstance(event, Interrupted))
        before = len(paused.measurements)
        answering = fake_model([reply(["Published."])], id="prov:mod")
        await collect(
            publisher(answering).run(
                resume=interrupt.state, approvals={interrupt.request.request_id: Approved()}
            )
        )
        resumed = paused.measurements[before:]
        self.assertEqual(
            [each for each in resumed if each.name == "gen_ai.invoke_agent.tool_calls"],
            [measured("gen_ai.invoke_agent.tool_calls", 1, AGENT)],
        )
        self.assertEqual(
            [each for each in resumed if each.name == "gen_ai.execute_tool.duration"], []
        )

        recorded = repr([*meter.measurements, *cut.measurements, *paused.measurements])
        self.assertNotIn("MARKER", recorded)
