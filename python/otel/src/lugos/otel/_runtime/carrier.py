# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""The per-run trace carrier (ADR 0017, section 9).

The caller's propagator writes the span the traced agent set into a plain dict, for the
caller's own requests. No global context or propagator is read or set.
"""

from .._domain.ports import Span, TextMapPropagator


class TraceCarrier:
    """One run's carrier; `trace_carrier` makes one. One carrier serves one run at a time."""

    def __init__(self, propagator: TextMapPropagator) -> None:
        """Keep the caller's propagator; use `trace_carrier`."""
        self._propagator = propagator
        self._current: Span | None = None

    def headers(self) -> dict[str, str]:
        """Return what the propagator writes for the run's current span.

        That span is the open `chat` span, else the agent span; `{}` before the run fills the
        carrier and after it ends.
        """
        headers: dict[str, str] = {}
        if self._current is not None:
            self._propagator.inject(headers, self._current)
        return headers

    def set(self, span: Span | None) -> None:
        """Set the run's current span: the traced agent's, as it folds each event."""
        self._current = span


def trace_carrier(propagator: TextMapPropagator) -> TraceCarrier:
    """Return a carrier writing through `propagator`, the caller's, such as a W3C one."""
    return TraceCarrier(propagator)
