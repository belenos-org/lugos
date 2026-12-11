# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/otel/test/acceptance/adapter-exceptions.test.ts
"""An exception of the caller's tracer, meter or `redact` stays out of the run (`lugos-9tm.7`).

Instrumentation must not break the application it observes, and a run's `result` resolves and
never raises. Each adapter here raises on one kind of call; the run still ends as it would
untraced, every span the tracer started is ended, and content that `redact` could not redact is
left out rather than recorded as it is.
"""

import json
from collections.abc import Mapping, Sequence
from typing import Literal

from lugos.core import Agent, RunResult
from lugos.otel import Attributes, RedactWhere, Span, SpanKind, traced_agent
from lugos.testing import OfflineAsyncTestCase, fake_model

from ..support.recording import (
    Call,
    RecordingTracer,
    agent_over,
    reply,
    tool,
)

CONTENT = ("gen_ai.input.messages", "gen_ai.tool.call.arguments", "gen_ai.tool.call.result")
SECRET = "4111111111111111"


class _Failing:
    """A span that raises on the calls `failing` names, after recording them."""

    def __init__(self, inner: Span, failing: frozenset[str]) -> None:
        self.inner = inner
        self._failing = failing

    def set_attributes(self, attributes: Attributes, /) -> None:
        self.inner.set_attributes(attributes)
        if "set_attributes" in self._failing:
            raise RuntimeError("the exporter is down")

    def set_status(self, status: Literal["error"], /) -> None:
        self.inner.set_status(status)
        if "set_status" in self._failing:
            raise RuntimeError("the exporter is down")

    def end(self, end_time: int, /) -> None:
        self.inner.end(end_time)
        if "end" in self._failing:
            raise RuntimeError("the exporter is down")


class FailingTracer(RecordingTracer):
    """A recording tracer whose spans raise on `failing`; `start_span` raises for tool spans
    when `failing` holds `start_span`.
    """

    def __init__(self, failing: frozenset[str]) -> None:
        """Record every span; raise on `failing`."""
        super().__init__()
        self._failing = failing

    def start_span(
        self,
        name: str,
        *,
        parent: Span | None,
        kind: SpanKind,
        attributes: Attributes,
        start_time: int,
    ) -> Span:
        """Record the span, then raise for a tool span when asked to."""
        inner = parent.inner if isinstance(parent, _Failing) else parent
        span = super().start_span(
            name, parent=inner, kind=kind, attributes=attributes, start_time=start_time
        )
        if "start_span" in self._failing and name.startswith("execute_tool"):
            raise RuntimeError("the exporter is down")
        return _Failing(span, self._failing)


class _Raising:
    """An instrument that raises on each value."""

    def add(self, amount: int | float, attributes: Mapping[str, str] | None = None) -> None:
        raise RuntimeError("the exporter is down")

    def record(self, amount: int | float, attributes: Mapping[str, str] | None = None) -> None:
        raise RuntimeError("the exporter is down")


class FailingMeter:
    """A meter whose instruments raise on each value."""

    def create_counter(self, name: str, unit: str = "", description: str = "") -> _Raising:
        """Return an instrument that raises."""
        return _Raising()

    def create_histogram(
        self,
        name: str,
        unit: str = "",
        description: str = "",
        *,
        explicit_bucket_boundaries_advisory: Sequence[float] | None = None,
    ) -> _Raising:
        """Return an instrument that raises."""
        return _Raising()


def agent() -> Agent:
    """Return an agent that calls `lookup` with a secret, then answers with it."""
    model = fake_model(
        [
            reply([], [Call(call_id="c1", name="lookup", input=json.dumps({"card": SECRET}))]),
            reply([f"Card {SECRET}."]),
        ]
    )
    return agent_over(model, tools=[tool("lookup", lambda _input, _ctx: {"card": SECRET})])


class AdapterExceptionsTest(OfflineAsyncTestCase):
    """The caller's adapters cannot break a traced run."""

    def assert_untouched(self, result: RunResult, tracer: RecordingTracer) -> None:
        """Assert that the run ended as it would untraced and that every started span ended."""
        self.assertEqual(result.stop_reason, "end")
        self.assertEqual(result.output, f"Card {SECRET}.")
        self.assertGreater(len(tracer.spans), 0)
        self.assertEqual([span.name for span in tracer.spans if span.end is None], [])

    async def test_a_raising_tracer(self) -> None:
        """given a tracer whose spans throw on every call, when a traced run with a tool call
        ends, then its result resolves and every span the tracer started is ended
        """
        failing = frozenset({"set_attributes", "set_status", "end"})
        tracer = FailingTracer(failing)
        result = await traced_agent(agent(), tracer=tracer).run("Find it.").result
        self.assert_untouched(result, tracer)

    async def test_a_tracer_that_cannot_start_a_span(self) -> None:
        """given a tracer whose startSpan throws for tool spans, when a traced run with a tool
        call ends, then its result resolves and every other span is ended
        """
        tracer = FailingTracer(frozenset({"start_span"}))
        result = await traced_agent(agent(), tracer=tracer).run("Find it.").result
        tool_spans = tracer.named("execute_tool")
        self.assertEqual(len(tool_spans), 1)
        tracer.spans.remove(tool_spans[0])
        self.assert_untouched(result, tracer)

    async def test_a_raising_meter(self) -> None:
        """given a meter whose instruments throw, when a traced run ends, then its result
        resolves and every span is ended
        """
        tracer = RecordingTracer()
        traced = traced_agent(agent(), tracer=tracer, meter=FailingMeter())
        result = await traced.run("Find it.").result
        self.assert_untouched(result, tracer)

    async def test_a_raising_redact(self) -> None:
        """given content 'span' and a redact that throws on tool results, when a traced run
        ends, then its result resolves, every span is ended, the tool result is left out and
        the other content is redacted
        """
        tracer = RecordingTracer()

        def redact(text: str, where: RedactWhere) -> str:
            if where == "tool.result":
                raise ValueError("the detector is down")
            return text.replace(SECRET, "[card]")

        traced = traced_agent(agent(), tracer=tracer, content="span", redact=redact)
        result = await traced.run(f"Find {SECRET}.").result
        self.assert_untouched(result, tracer)
        self.assertNotIn(SECRET, json.dumps([span.attributes for span in tracer.spans]))
        lookup = tracer.one("execute_tool lookup").attributes
        self.assertNotIn("gen_ai.tool.call.result", lookup)
        self.assertEqual(lookup["gen_ai.tool.call.arguments"], {"card": "[card]"})

    async def test_a_redact_that_always_raises(self) -> None:
        """given content 'span' and a redact that always throws, when a traced run ends, then
        its result resolves, every span is ended and no content attribute is recorded
        """
        tracer = RecordingTracer()

        def redact(text: str, where: RedactWhere) -> str:
            raise ValueError("the detector is down")

        traced = traced_agent(agent(), tracer=tracer, content="span", redact=redact)
        result = await traced.run(f"Find {SECRET}.").result
        self.assert_untouched(result, tracer)
        for span in tracer.spans:
            for key in (*CONTENT, "gen_ai.output.messages"):
                self.assertNotIn(key, span.attributes, span.name)
