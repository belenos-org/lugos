# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""The traced agent (ADR 0010, section 5).

It runs the inner agent, re-yields every event unchanged and applies the fold's span operations
to the caller's tracer, with explicit parents only. Its run handle owns the iteration, so that a
consumer that breaks out or only awaits `result` is traced to the run's end.
"""

from collections.abc import AsyncGenerator, Callable, Mapping
from typing import Literal, Protocol

from lugos.core import (
    AbortController,
    AbortSignal,
    AgentEvent,
    Approvals,
    Clock,
    Conversation,
    ModelPort,
    RunHandle,
    RunInput,
    SavePort,
    SerializedRunState,
)

from .._domain.metrics import INSTRUMENTS, Measurement, metric_fold
from .._domain.ports import Meter, Span, Tracer
from .._domain.spans import (
    Prompt,
    Redact,
    SetOp,
    SpanOp,
    StartOp,
    TraceState,
    spans,
    trace_state,
)
from .carrier import TraceCarrier
from .clock import SystemClock

RunAttributes = Mapping[str, str | int | float | bool]
"""The caller's attributes of a run's agent span."""


class TraceableAgent(Protocol):
    """What `traced_agent` wraps: an `Agent`, a traced one, or any object that runs like one."""

    @property
    def name(self) -> str:
        """The agent's name."""
        ...

    def run(
        self,
        input: RunInput | None = None,
        *,
        context: object = None,
        signal: AbortSignal | None = None,
        model: ModelPort | None = None,
        resume: SerializedRunState | None = None,
        approvals: Approvals | None = None,
        conversation: Conversation | None = None,
        durable: SavePort | None = None,
    ) -> RunHandle:
        """Start a run; nothing happens until its handle is iterated or awaited."""
        ...


class TracedAgent:
    """An agent whose runs record spans of the GenAI semantic conventions, derived from events."""

    def __init__(
        self,
        agent: TraceableAgent,
        tracer: Tracer,
        clock: Clock,
        parent: Span | None,
        content: Literal["none", "span"],
        agent_id: str | None,
        prompt: Prompt | None,
        redact: Redact | None,
        meter: Meter | None,
        run_attributes: Callable[[Mapping[str, object]], RunAttributes] | None,
        carrier: Callable[[Mapping[str, object]], TraceCarrier | None] | None,
    ) -> None:
        """Keep the inner agent and the options; use `traced_agent`."""
        self._agent = agent
        self._tracer = tracer
        self._clock = clock
        self._parent = parent
        self._content: Literal["none", "span"] = content
        self._agent_id = agent_id
        self._prompt = prompt
        self._redact = redact
        self._run_attributes = run_attributes
        self._carrier = carrier
        # The instruments are created once, here, and none without a meter.
        self._record = None if meter is None else _recorder(meter)

    @property
    def name(self) -> str:
        """The inner agent's name."""
        return self._agent.name

    def run(
        self,
        input: RunInput | None = None,
        *,
        context: object = None,
        signal: AbortSignal | None = None,
        model: ModelPort | None = None,
        resume: SerializedRunState | None = None,
        approvals: Approvals | None = None,
        conversation: Conversation | None = None,
        durable: SavePort | None = None,
    ) -> RunHandle:
        """Run the inner agent with the same options, tracing its events.

        Closing the iteration early aborts the inner run through a signal of the traced agent's
        own, never the caller's `signal`, and folds the rest of its events so that every span ends.
        """
        given = {
            "context": context,
            "signal": signal,
            "model": model,
            "resume": resume,
            "approvals": approvals,
            "conversation": conversation,
            "durable": durable,
        }
        options = {key: value for key, value in given.items() if value is not None}
        own = AbortController()
        inner = self._agent.run(
            input,
            context=context,
            signal=own.signal if signal is None else AbortSignal.any([signal, own.signal]),
            model=model,
            resume=resume,
            approvals=approvals,
            conversation=conversation,
            durable=durable,
        )
        named = conversation.id if conversation is not None else None
        held = resume.conversation if resume is not None else None
        attributes = None if self._run_attributes is None else self._run_attributes(options)
        state = trace_state(
            content=self._content,
            input=input,
            conversation=named or (held.id if held is not None else None),
            agent_id=self._agent_id,
            run_attributes=attributes,
            prompt=self._prompt,
            redact=self._redact,
        )
        carrier = None if self._carrier is None else self._carrier(options)
        return RunHandle(self._traced(inner, state, carrier), own.abort)

    async def _traced(
        self, inner: RunHandle, state: TraceState, carrier: TraceCarrier | None
    ) -> AsyncGenerator[AgentEvent, None]:
        opened: dict[str, Span] = {}
        record = self._record
        measure = metric_fold()

        def apply(op: SpanOp) -> None:
            # Each call to the caller's tracer is guarded: an exception drops that operation,
            # never the run, and a span whose attributes or status failed still ends.
            if isinstance(op, StartOp):
                parent = self._parent if op.key == "agent" else opened.get("agent")
                try:
                    opened[op.key] = self._tracer.start_span(
                        op.name,
                        parent=parent,
                        kind=op.kind,
                        attributes=op.attributes,
                        start_time=op.at * 1_000_000,
                    )
                except Exception:
                    pass
                return
            span = opened.get(op.key)
            if span is None:
                return
            _quietly(lambda: span.set_attributes(op.attributes))
            if isinstance(op, SetOp):
                return
            if op.failed:
                _quietly(lambda: span.set_status("error"))
            del opened[op.key]
            _quietly(lambda: span.end(op.at * 1_000_000))

        async for event in inner:
            now = self._clock.now()
            state, ops = spans(state, event, now)
            for op in ops:
                apply(op)
            if carrier is not None and ops:
                # The open chat span, else the agent span: never a tool span, whose siblings run.
                chat = next((span for key, span in opened.items() if key.startswith("chat:")), None)
                carrier.set(chat or opened.get("agent"))
            if record is not None:
                for measurement in measure(event, now):
                    try:
                        record(measurement)
                    except Exception:  # the caller's meter never breaks the run
                        pass
            yield event


def _quietly(call: Callable[[], None]) -> None:
    """Run one call to the caller's tracer or meter; its exception stays out of the run."""
    try:
        call()
    except Exception:
        pass


def _recorder(meter: Meter) -> Callable[[Measurement], None]:
    """Create the instruments on the caller's meter; the result records one measurement."""
    instruments: dict[str, Callable[[int | float, Mapping[str, str]], None]] = {}
    for each in INSTRUMENTS:
        if each.buckets is None:
            instruments[each.name] = meter.create_counter(each.name, unit=each.unit).add
        else:
            advice = list(each.buckets)
            instruments[each.name] = meter.create_histogram(
                each.name, unit=each.unit, explicit_bucket_boundaries_advisory=advice
            ).record

    def record(measurement: Measurement) -> None:
        instruments[measurement.name](measurement.value, measurement.attributes)

    return record


def traced_agent(
    agent: TraceableAgent,
    *,
    tracer: Tracer,
    clock: Clock | None = None,
    parent: Span | None = None,
    content: Literal["none", "span"] = "none",
    agent_id: str | None = None,
    prompt: Prompt | None = None,
    redact: Redact | None = None,
    meter: Meter | None = None,
    run_attributes: Callable[[Mapping[str, object]], RunAttributes] | None = None,
    carrier: Callable[[Mapping[str, object]], TraceCarrier | None] | None = None,
) -> TracedAgent:
    """Return an agent whose runs record spans of the GenAI semantic conventions.

    `tracer` is the caller's, from its own provider. `clock` times the spans (default: the system
    time); `parent` is the agent span's parent (default: none, a root span); `content="span"`
    records the run's input and output and the tool calls' arguments and results (default
    `"none"`). `agent_id`, the caller's stable id, is recorded as `gen_ai.agent.id` on every span;
    `run_attributes` gives the caller's attributes of each run's agent span from the run's
    keyword arguments (those given), and lugos's own attributes overwrite them. Neither has a
    default: lugos never sets an identity. `prompt` is recorded as `gen_ai.prompt.name` and
    `gen_ai.prompt.version` on each `chat` span only. `redact`, the caller's function, replaces
    what must not be recorded in each content attribute, string leaf by string leaf: the input
    (`"user"`), each tool call's arguments (`"tool.arguments"`), each tool result
    (`"tool.result"`) and the output (`"assistant"`); with `content="none"` it is never called.
    `meter`, the caller's, receives the 14 instruments of the conventions, created here once, and
    each run's measurements, timed by `clock`. `carrier` gives each run's `TraceCarrier` from its
    keyword arguments; the run's spans fill it.
    """
    return TracedAgent(
        agent,
        tracer,
        clock or SystemClock(),
        parent,
        content,
        agent_id,
        prompt,
        redact,
        meter,
        run_attributes,
        carrier,
    )
