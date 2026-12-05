# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/otel/test/usage/propagate-trace-context.test.ts
"""Task: put the run's trace context on your own outbound requests (model, remote agent, MCP).

Each run gets its own `trace_carrier`, built on your propagator and passed in the run context;
`traced_agent` fills it as the run's spans open and close, and your request callbacks read its
`headers()`. A carrier outside a run gives `{}`. The propagator below is a minimal W3C Trace
Context one over the test's tracer; in production, adapt the one your OpenTelemetry setup uses.
"""

from collections.abc import Mapping
from dataclasses import dataclass

from lugos.core import Budget, FinishPart, FinishReason, TextDeltaPart, define_agent
from lugos.otel import TraceCarrier, trace_carrier, traced_agent
from lugos.testing import OfflineAsyncTestCase, fake_model

from ..support.models import Reading
from ..support.recording import RecordingTracer, W3cPropagator, span_id


@dataclass(frozen=True, kw_only=True)
class Session:
    """The run's context."""

    carrier: TraceCarrier


def carrier_of(options: Mapping[str, object]) -> TraceCarrier | None:
    """Return the carrier of the run's context."""
    context = options.get("context")
    return context.carrier if isinstance(context, Session) else None


class PropagateTraceContextTest(OfflineAsyncTestCase):
    """Propagate the trace context."""

    async def test_model_request(self) -> None:
        """given a run whose context holds a traceCarrier that tracedAgent fills, when the run's
        model makes its request, then the request reads the traceparent of the run's chat span,
        and the carrier gives {} before and after the run
        """
        tracer = RecordingTracer()
        sent: list[dict[str, str]] = []

        def model_for(carrier: TraceCarrier) -> Reading:
            """Return a model built per run: its requests read the run's carrier."""
            replies = fake_model(
                [
                    [
                        TextDeltaPart(delta="Hello."),
                        FinishPart(finish_reason=FinishReason(unified="stop")),
                    ]
                ],
                id="demo:demo-model",
            )
            return Reading(replies, lambda: sent.append(carrier.headers()))

        agent = traced_agent(
            define_agent(
                name="support",
                model=fake_model([], id="demo:demo-model"),
                budget=Budget(max_steps=1),
            ),
            tracer=tracer,
            carrier=carrier_of,
        )

        carrier = trace_carrier(W3cPropagator())
        self.assertEqual(carrier.headers(), {})  # no run has filled it yet
        session = Session(carrier=carrier)
        await agent.run("Hi", context=session, model=model_for(carrier)).result
        self.assertEqual(carrier.headers(), {})  # the run ended: nothing to propagate

        chat = tracer.one("chat demo-model")
        self.assertEqual(sent, [{"traceparent": f"00-{chat.trace_id}-{span_id(chat)}-01"}])
