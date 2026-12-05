# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""The test oracle: a hand-written recording tracer, meter and propagator (ADR 0018, section 13).

No OpenTelemetry package enters the tree: these satisfy the structural protocols of lugos.otel
and keep everything lugos gives them, as `scripts/conformance/wave2/otel.ts` does for the
reference's fixtures. Plus scripted agents over offline models, fixed clocks and sequential ids.
"""

from collections.abc import AsyncIterable, Callable, Mapping, MutableMapping, Sequence
from dataclasses import dataclass, field
from typing import Literal

from lugos.core import (
    Agent,
    AgentEvent,
    Budget,
    Clock,
    FinishPart,
    FinishReason,
    JsonValue,
    ModelPort,
    ModelStreamPart,
    ReportedUsage,
    TextDeltaPart,
    Tool,
    ToolCall,
    ToolContext,
    define_agent,
)
from lugos.otel import Attributes, Span, SpanKind
from lugos.testing import fixed_clock, sequential_ids


@dataclass(kw_only=True)
class RecordedSpan:
    """One span as the tracer kept it: times in nanoseconds, its final attributes and status."""

    id: str
    trace_id: str
    parent: "RecordedSpan | None"
    name: str
    kind: SpanKind
    start: int
    end: int | None = None
    attributes: dict[str, JsonValue] = field(default_factory=lambda: {})
    status: Literal["unset", "error"] = "unset"

    def set_attributes(self, attributes: Attributes, /) -> None:
        """Keep `attributes`."""
        self.attributes.update(attributes)

    def set_status(self, status: Literal["error"], /) -> None:
        """Keep the status."""
        self.status = status

    def end_at(self, end_time: int) -> None:
        """Keep the end time; a second end fails the test."""
        if self.end is not None:
            raise AssertionError(f"span {self.name} ended twice")
        self.end = end_time


class _Handle:
    """The span lugos holds: it records into its `RecordedSpan`."""

    def __init__(self, record: RecordedSpan, ended: list[RecordedSpan]) -> None:
        self.record = record
        self._ended = ended

    def set_attributes(self, attributes: Attributes, /) -> None:
        self.record.set_attributes(attributes)

    def set_status(self, status: Literal["error"], /) -> None:
        self.record.set_status(status)

    def end(self, end_time: int, /) -> None:
        self.record.end_at(end_time)
        self._ended.append(self.record)


class RecordingTracer:
    """A tracer that keeps every span it starts, in start order, ids `span-<n>`."""

    def __init__(self) -> None:
        """Start with no span."""
        self.spans: list[RecordedSpan] = []
        self.ended: list[RecordedSpan] = []
        """The spans that ended, in the order they ended."""
        self._traces = 0

    def start_span(
        self,
        name: str,
        *,
        parent: Span | None,
        kind: SpanKind,
        attributes: Attributes,
        start_time: int,
    ) -> Span:
        """Record a span; a root span starts a new trace."""
        parent_record = recorded(parent) if parent is not None else None
        if parent_record is None:
            self._traces += 1
        trace_id = f"{self._traces:032x}" if parent_record is None else parent_record.trace_id
        record = RecordedSpan(
            id=f"span-{len(self.spans) + 1}",
            trace_id=trace_id,
            parent=parent_record,
            name=name,
            kind=kind,
            start=start_time,
            attributes=dict(attributes),
        )
        self.spans.append(record)
        return _Handle(record, self.ended)

    def named(self, prefix: str) -> list[RecordedSpan]:
        """Return the spans whose name starts with `prefix`, in start order."""
        return [span for span in self.spans if span.name.startswith(prefix)]

    def one(self, name: str) -> RecordedSpan:
        """Return the one span named `name`; fail when there is none or more than one."""
        found = [span for span in self.spans if span.name == name]
        if len(found) != 1:
            raise AssertionError(f"{len(found)} spans are named {name}")
        return found[0]


def recorded(span: Span) -> RecordedSpan:
    """Return the record behind a span the recording tracer started."""
    if not isinstance(span, _Handle):
        raise AssertionError(f"not a recorded span: {span!r}")
    return span.record


def ms(nanoseconds: int) -> int | float:
    """Return nanoseconds as milliseconds: an integer when exact."""
    whole, rest = divmod(nanoseconds, 1_000_000)
    return whole if rest == 0 else nanoseconds / 1e6


def span_json(span: RecordedSpan) -> JsonValue:
    """Return a span as the otel fixtures write it."""
    return {
        "id": span.id,
        "parent": None if span.parent is None else span.parent.id,
        "name": span.name,
        "kind": span.kind,
        "start": ms(span.start),
        "end": None if span.end is None else ms(span.end),
        "attributes": dict(span.attributes),
        "status": span.status,
    }


@dataclass(frozen=True, kw_only=True)
class Created:
    """An instrument created on the meter."""

    name: str
    kind: Literal["histogram", "counter"]
    unit: str
    buckets: tuple[float, ...] | None


@dataclass(frozen=True, kw_only=True)
class Measured:
    """One value recorded or added, with its attributes."""

    name: str
    value: int | float
    attributes: Mapping[str, str]


class _Instrument:
    """A counter and a histogram at once: both record into the meter."""

    def __init__(self, name: str, measurements: list[Measured]) -> None:
        self._name = name
        self._measurements = measurements

    def add(self, amount: int | float, attributes: Mapping[str, str] | None = None) -> None:
        self._measurements.append(
            Measured(name=self._name, value=amount, attributes=dict(attributes or {}))
        )

    def record(self, amount: int | float, attributes: Mapping[str, str] | None = None) -> None:
        self.add(amount, attributes)


class RecordingMeter:
    """A meter that keeps each instrument created and each measurement, in order."""

    def __init__(self) -> None:
        """Start with no instrument."""
        self.created: list[Created] = []
        self.measurements: list[Measured] = []

    def create_counter(self, name: str, unit: str = "", description: str = "") -> _Instrument:
        """Record a counter."""
        self.created.append(Created(name=name, kind="counter", unit=unit, buckets=None))
        return _Instrument(name, self.measurements)

    def create_histogram(
        self,
        name: str,
        unit: str = "",
        description: str = "",
        *,
        explicit_bucket_boundaries_advisory: Sequence[float] | None = None,
    ) -> _Instrument:
        """Record a histogram and its bucket advice."""
        advice = explicit_bucket_boundaries_advisory
        buckets = None if advice is None else tuple(advice)
        self.created.append(Created(name=name, kind="histogram", unit=unit, buckets=buckets))
        return _Instrument(name, self.measurements)

    def of(self, name: str) -> list[Measured]:
        """Return the measurements of the instrument `name`, in order."""
        return [each for each in self.measurements if each.name == name]


class W3cPropagator:
    """A W3C Trace Context propagator (version `00`) over the recording tracer's spans."""

    def inject(self, carrier: MutableMapping[str, str], span: Span, /) -> None:
        """Write `traceparent` for `span`."""
        record = recorded(span)
        carrier["traceparent"] = f"00-{record.trace_id}-{span_id(record)}-01"


def span_id(span: RecordedSpan) -> str:
    """Return the span id the propagator writes for `span`."""
    return f"{int(span.id.removeprefix('span-')):016x}"


def traceparent(headers: Mapping[str, str]) -> dict[str, str] | None:
    """Return the fields of a `traceparent` value, or None when there is none."""
    value = headers.get("traceparent")
    if value is None:
        return None
    version, trace_id, parent_id, flags = value.split("-")
    return {"version": version, "trace_id": trace_id, "parent_id": parent_id, "flags": flags}


TEN_FIVE = ReportedUsage(input_tokens=10, output_tokens=5)
"""The usage a scripted reply reports by default."""


@dataclass(frozen=True, kw_only=True)
class Call:
    """A tool call of a scripted reply."""

    call_id: str
    name: str
    input: str = "{}"


def reply(
    deltas: Sequence[str],
    calls: Sequence[Call] = (),
    usage: ReportedUsage | None = TEN_FIVE,
    finish: bool = True,
) -> list[ModelStreamPart]:
    """Return a reply that streams `deltas`, calls `calls`, then finishes with `usage`."""
    parts: list[ModelStreamPart] = [TextDeltaPart(delta=delta) for delta in deltas]
    parts += [ToolCall(call_id=call.call_id, name=call.name, input=call.input) for call in calls]
    if finish:
        unified = "tool-calls" if calls else "stop"
        parts.append(FinishPart(finish_reason=FinishReason(unified=unified), usage=usage))
    return parts


def tool(name: str, execute: Callable[[object, ToolContext], object] | None = None) -> Tool[object]:
    """Return a read tool whose `execute` is given, else one that returns `{ok: true}`."""
    return Tool(
        name=name,
        description=f"The {name} tool.",
        input_schema={"type": "object"},
        effect="read",
        execute=execute or (lambda _input, _ctx: {"ok": True}),
    )


def agent_over(
    model: ModelPort,
    *,
    tools: Sequence[Tool[object]] = (),
    clock: Clock | None = None,
    ids_prefix: str = "lugos-",
    stream_text: Literal["live", "held"] | None = None,
) -> Agent:
    """Return an agent named `reader` over `model`, with a fixed clock and sequential ids."""
    return define_agent(
        name="reader",
        model=model,
        budget=Budget(max_steps=5),
        tools=tools,
        clock=clock or fixed_clock(0),
        ids=sequential_ids(ids_prefix),
        stream_text=stream_text,
    )


async def collect(run: AsyncIterable[AgentEvent]) -> list[AgentEvent]:
    """Return every event of a run, in order."""
    return [event async for event in run]
