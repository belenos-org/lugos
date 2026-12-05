# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""Task: give lugos your own tracer, meter and propagator.

lugos.otel imports no OpenTelemetry package: it calls a few methods, named by structural
protocols. Your meter, from OpenTelemetry's Python API, satisfies `Meter` as it is. On the trace
side, a span's kind and status and the context that holds a span are the API's own types, so you
pass a small adapter; the classes below have the shape of one, over the application's own records
instead of an SDK, so that the page runs offline.
"""

from collections.abc import Mapping, MutableMapping, Sequence
from dataclasses import dataclass, field
from typing import Literal

from lugos.core import (
    Budget,
    FinishPart,
    FinishReason,
    ReportedUsage,
    TextDelta,
    TextDeltaPart,
    define_agent,
)
from lugos.otel import (
    Attributes,
    Counter,
    Histogram,
    Meter,
    Redact,
    RedactWhere,
    Span,
    SpanKind,
    TextMapPropagator,
    TraceCarrier,
    TracedAgent,
    Tracer,
    trace_carrier,
    traced_agent,
)
from lugos.testing import OfflineAsyncTestCase, fake_model, fixed_clock


@dataclass(kw_only=True)
class AppSpan:
    """A span of the application: with OpenTelemetry, it would wrap the SDK's span."""

    name: str
    kind: SpanKind
    parent: "AppSpan | None"
    start: int
    attributes: dict[str, object] = field(default_factory=lambda: {})
    error: bool = False
    end_time: int | None = None

    def set_attributes(self, attributes: Attributes, /) -> None:
        """Keep the attributes: `span.set_attributes(attributes)` with OpenTelemetry."""
        self.attributes.update(attributes)

    def set_status(self, status: Literal["error"], /) -> None:
        """Mark the span failed: `span.set_status(StatusCode.ERROR)` with OpenTelemetry."""
        self.error = status == "error"

    def end(self, end_time: int, /) -> None:
        """End the span, in nanoseconds since the epoch: `span.end(end_time)`."""
        self.end_time = end_time


class AppTracer:
    """The application's tracer: with OpenTelemetry, `tracer.start_span(name, context=...)`."""

    def __init__(self) -> None:
        """Start with no span."""
        self.spans: list[AppSpan] = []

    def start_span(
        self,
        name: str,
        *,
        parent: Span | None,
        kind: SpanKind,
        attributes: Attributes,
        start_time: int,
    ) -> Span:
        """Start a span; with OpenTelemetry, the parent's context is `set_span_in_context`."""
        owner = parent if isinstance(parent, AppSpan) else None
        span = AppSpan(name=name, kind=kind, parent=owner, start=start_time)
        span.set_attributes(attributes)
        self.spans.append(span)
        return span


class AppPropagator:
    """The application's propagator: with OpenTelemetry, `inject(carrier, context=...)`."""

    def inject(self, carrier: MutableMapping[str, str], span: Span, /) -> None:
        """Write the span's name as a header: a real propagator writes `traceparent`."""
        if isinstance(span, AppSpan):
            carrier["x-span"] = span.name


@dataclass(kw_only=True)
class AppInstrument:
    """A counter or histogram of the application's meter."""

    name: str
    values: list[tuple[float, Mapping[str, str]]] = field(default_factory=lambda: [])

    def add(self, amount: int | float, attributes: Mapping[str, str] | None = None) -> None:
        """Add a value to the counter."""
        self.values.append((amount, dict(attributes or {})))

    def record(self, amount: int | float, attributes: Mapping[str, str] | None = None) -> None:
        """Record a value in the histogram."""
        self.values.append((amount, dict(attributes or {})))


class AppMeter:
    """The application's meter: OpenTelemetry's `Meter` has these two methods as they are."""

    def __init__(self) -> None:
        """Start with no instrument."""
        self.instruments: dict[str, AppInstrument] = {}

    def create_counter(self, name: str, unit: str = "", description: str = "") -> Counter:
        """Create a counter."""
        return self.instruments.setdefault(name, AppInstrument(name=name))

    def create_histogram(
        self,
        name: str,
        unit: str = "",
        description: str = "",
        *,
        explicit_bucket_boundaries_advisory: Sequence[float] | None = None,
    ) -> Histogram:
        """Create a histogram with its bucket advice."""
        return self.instruments.setdefault(name, AppInstrument(name=name))


class BringYourOwnTracerAndMeterTest(OfflineAsyncTestCase):
    """Bring your own tracer and meter."""

    async def test_own_objects(self) -> None:
        """FR-LANG33: given an application's own tracer, span, meter and propagator written
        against the structural protocols, with no OpenTelemetry package, when a traced run is
        made, then its spans, measurements and trace headers reach the application's objects
        """
        tracer, meter = AppTracer(), AppMeter()
        own_tracer: Tracer = tracer
        own_meter: Meter = meter
        propagator: TextMapPropagator = AppPropagator()
        carrier = trace_carrier(propagator)
        sent: list[dict[str, str]] = []

        def hidden(text: str, _where: RedactWhere) -> str:
            return text.replace("secret", "[hidden]")

        hide: Redact = hidden

        def carrier_of(_options: Mapping[str, object]) -> TraceCarrier:
            return carrier

        agent = define_agent(
            name="support",
            model=fake_model(
                [
                    [
                        TextDeltaPart(delta="Hello."),
                        FinishPart(
                            finish_reason=FinishReason(unified="stop"),
                            usage=ReportedUsage(input_tokens=12, output_tokens=3),
                        ),
                    ]
                ],
                id="local:small",
            ),
            budget=Budget(max_steps=1),
        )
        traced: TracedAgent = traced_agent(
            agent,
            tracer=own_tracer,
            meter=own_meter,
            clock=fixed_clock(1_000, 10),
            content="span",
            redact=hide,
            carrier=carrier_of,
        )
        handle = traced.run("A secret question.")
        async for event in handle:
            if isinstance(event, TextDelta):
                sent.append(carrier.headers())
        await handle.result

        self.assertEqual(
            [span.name for span in tracer.spans], ["invoke_agent support", "chat small"]
        )
        run, chat = tracer.spans
        self.assertIs(chat.parent, run)
        self.assertEqual((run.kind, chat.kind), ("internal", "client"))
        self.assertEqual(run.start, 1_000 * 1_000_000)
        self.assertIn("[hidden]", str(run.attributes["gen_ai.input.messages"]))
        self.assertEqual(sent, [{"x-span": "chat small"}])
        tokens = meter.instruments["gen_ai.client.inference.usage.input_tokens"].values
        self.assertEqual([value for value, _ in tokens], [12])
        self.assertEqual(len(meter.instruments), 14)
