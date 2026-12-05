# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""The caller's tracer, meter and propagator, as structural protocols (ADR 0018, section 13).

lugos imports no OpenTelemetry package: these are the few methods it calls. The meter side has
the names and parameters of OpenTelemetry's Python API, so its `Meter` satisfies them as it is.
On the trace side, a span's kind and status and the context that holds a span are the API's own
types, which lugos cannot name without the package: they are plain values here, and the README
shows the few lines that adapt an OpenTelemetry tracer and propagator.
"""

from collections.abc import Mapping, MutableMapping, Sequence
from typing import Literal, Protocol

from lugos.core import JsonValue

SpanKind = Literal["internal", "client"]
"""A span's kind: `client` for a model call, `internal` for the run and its tool calls."""

Attributes = Mapping[str, JsonValue]
"""A span's attributes. Content attributes hold JSON data, as the conventions' schemas define."""


class Span(Protocol):
    """A started span of the caller's tracer."""

    def set_attributes(self, attributes: Attributes, /) -> None:
        """Set `attributes`, replacing any of the same names."""
        ...

    def set_status(self, status: Literal["error"], /) -> None:
        """Mark the span's status ERROR; lugos never sets another status."""
        ...

    def end(self, end_time: int, /) -> None:
        """End the span at `end_time`, in nanoseconds since the Unix epoch."""
        ...


class Tracer(Protocol):
    """The caller's tracer, from its own provider: lugos has no default one."""

    def start_span(
        self,
        name: str,
        *,
        parent: Span | None,
        kind: SpanKind,
        attributes: Attributes,
        start_time: int,
    ) -> Span:
        """Start a span, the child of `parent` or a root; `start_time` is in nanoseconds."""
        ...


class TextMapPropagator(Protocol):
    """The caller's propagator, for example a W3C Trace Context one."""

    def inject(self, carrier: MutableMapping[str, str], span: Span, /) -> None:
        """Write the context of `span` into `carrier`."""
        ...


class Counter(Protocol):
    """A counter of the caller's meter."""

    def add(self, amount: int | float, attributes: Mapping[str, str] | None = None) -> None:
        """Add `amount` with `attributes`."""
        ...


class Histogram(Protocol):
    """A histogram of the caller's meter."""

    def record(self, amount: int | float, attributes: Mapping[str, str] | None = None) -> None:
        """Record `amount` with `attributes`."""
        ...


class Meter(Protocol):
    """The caller's meter, as OpenTelemetry's Python API defines it; lugos creates only these."""

    def create_counter(self, name: str, unit: str = "", description: str = "") -> Counter:
        """Create a counter."""
        ...

    def create_histogram(
        self,
        name: str,
        unit: str = "",
        description: str = "",
        *,
        explicit_bucket_boundaries_advisory: Sequence[float] | None = None,
    ) -> Histogram:
        """Create a histogram with its bucket advice."""
        ...
