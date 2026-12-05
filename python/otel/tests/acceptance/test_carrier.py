# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/otel/test/acceptance/carrier.test.ts
"""FR-GOV25 and FR-GOV27 (ADR 0017, section 9): the per-run trace carrier.

The first test is the feasibility check of section 9: the carrier is set synchronously by the
fold that opens the spans and read synchronously by the caller's callbacks, at the moment each
model request and tool request is made, with no context variable.
"""

import asyncio
import re
from collections.abc import Mapping
from dataclasses import dataclass
from pathlib import Path

from lugos.core import Budget, Tool, ToolContext, define_agent
from lugos.otel import TraceCarrier, trace_carrier, traced_agent
from lugos.testing import OfflineAsyncTestCase, fake_model, fixed_clock, sequential_ids

from ..support.models import Reading
from ..support.recording import (
    Call,
    RecordingTracer,
    W3cPropagator,
    collect,
    reply,
    span_id,
    traceparent,
)

SOURCES = Path(__file__).resolve().parents[2] / "src" / "lugos" / "otel"


@dataclass(frozen=True, kw_only=True)
class Session:
    """The run's context: its carrier and a label."""

    carrier: TraceCarrier
    label: str


@dataclass(frozen=True, kw_only=True)
class Seen:
    """What a request read from its run's carrier."""

    label: str
    at: str
    headers: Mapping[str, str]


def carrier_of(options: Mapping[str, object]) -> TraceCarrier | None:
    """Return the carrier the run's context holds."""
    context = options.get("context")
    return context.carrier if isinstance(context, Session) else None


class CarrierTest(OfflineAsyncTestCase):
    """FR-GOV25 and FR-GOV27 the per-run trace carrier."""

    async def test_concurrent_runs(self) -> None:
        """FR-GOV25: given tracedAgent with carrier returning each run's traceCarrier(propagator)
        from its context, a hand-written W3C propagator, per-run models and tools that read the
        carrier when their request is made, and two runs made concurrently (feasibility check of
        ADR 0017 section 9), when each run makes two model calls and a batch of two tool calls,
        then each model request carries its run's trace id and its chat span as parent, each
        tool request the agent span, and the runs keep their own trace ids
        """
        tracer = RecordingTracer()
        seen: list[Seen] = []

        def read(session: Session, at: str) -> None:
            seen.append(Seen(label=session.label, at=at, headers=session.carrier.headers()))

        def remote(name: str) -> Tool[object]:
            async def execute(_input: object, ctx: ToolContext) -> object:
                await asyncio.sleep(0)
                assert isinstance(ctx.context, Session)
                read(ctx.context, name)
                return {"ok": True}

            return Tool(
                name=name,
                description=f"The {name} remote agent.",
                input_schema={"type": "object"},
                effect="read",
                execute=execute,
            )

        def model_for(session: Session) -> Reading:
            """Return the run's own model, as a caller builds a provider-http model per run."""
            calls = [Call(call_id="a", name="remote_a"), Call(call_id="b", name="remote_b")]
            inner = fake_model([reply(["Asking."], calls), reply(["Done."])], id="prov:mod")
            step = 0

            def on_request() -> None:
                nonlocal step
                step += 1
                read(session, f"model {step}")

            return Reading(inner, on_request)

        agent = define_agent(
            name="reader",
            model=fake_model([], id="prov:mod"),
            tools=[remote("remote_a"), remote("remote_b")],
            budget=Budget(max_steps=4),
            clock=fixed_clock(0),
            ids=sequential_ids("lugos-"),
        )
        traced = traced_agent(agent, tracer=tracer, carrier=carrier_of)
        propagator = W3cPropagator()

        async def run(label: str) -> None:
            session = Session(carrier=trace_carrier(propagator), label=label)
            await collect(traced.run(label, context=session, model=model_for(session)))

        await asyncio.gather(run("one"), run("two"))

        traces: set[str] = set()
        for label in ("one", "two"):
            mine = [each for each in seen if each.label == label]
            self.assertEqual(
                sorted(each.at for each in mine), ["model 1", "model 2", "remote_a", "remote_b"]
            )
            first = traceparent(mine[0].headers)
            self.assertIsNotNone(first)
            assert first is not None
            trace_id = first["trace_id"]
            traces.add(trace_id)
            of_run = [span for span in tracer.spans if span.trace_id == trace_id]
            agent_span = next(span for span in of_run if span.name == "invoke_agent reader")
            for each in mine:
                if each.at.startswith("model "):
                    step = int(each.at.removeprefix("model "))
                    parent = next(s for s in of_run if s.attributes.get("lugos.step") == step)
                else:
                    parent = agent_span
                self.assertEqual(
                    traceparent(each.headers),
                    {
                        "version": "00",
                        "trace_id": trace_id,
                        "parent_id": span_id(parent),
                        "flags": "01",
                    },
                )
            self.assertEqual(
                sorted(span.name for span in of_run),
                [
                    "chat mod",
                    "chat mod",
                    "execute_tool remote_a",
                    "execute_tool remote_b",
                    "invoke_agent reader",
                ],
            )
        self.assertEqual(len(traces), 2)

    async def test_unfilled_and_ended(self) -> None:
        """FR-GOV27: given tracedAgent without carrier, a carrier that no run filled and a
        carrier whose run ended, when a traced run is made and each carrier is read, then the
        unfilled and ended carriers give {} and the module source calls neither the context nor
        the propagation global
        """
        tracer = RecordingTracer()
        propagator = W3cPropagator()
        unfilled = trace_carrier(propagator)
        ended = trace_carrier(propagator)
        at_model: list[dict[str, str]] = []

        model = Reading(
            fake_model([reply(["Hi."])], id="prov:mod"),
            lambda: at_model.append(unfilled.headers()),
        )
        agent = define_agent(name="reader", model=model, budget=Budget(max_steps=2))
        await collect(traced_agent(agent, tracer=tracer).run("Hi"))
        self.assertEqual(at_model, [{}])
        self.assertEqual(unfilled.headers(), {})

        during: list[dict[str, str]] = []
        filling = Reading(
            fake_model([reply(["Hi."])], id="prov:mod"), lambda: during.append(ended.headers())
        )
        second = define_agent(name="reader", model=filling, budget=Budget(max_steps=2))
        await collect(traced_agent(second, tracer=tracer, carrier=lambda _: ended).run("Hi"))
        parsed = traceparent(during[0])
        self.assertEqual(None if parsed is None else parsed["version"], "00")
        self.assertEqual(ended.headers(), {})

        # No global context or propagation API: the carrier is set by the fold, never made active.
        for path in sorted(SOURCES.rglob("*.py")):
            text = path.read_text("utf-8")
            self.assertIsNone(re.search(r"\b(context|propagation)\.[a-zA-Z_]+\(", text), path)
            self.assertNotIn("contextvars", text)
            self.assertNotIn("opentelemetry", text.replace("OpenTelemetry", ""))
