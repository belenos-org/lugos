# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# lugos.otel: the declarations of __all__, from pyright --createstub (FR-LANG16).

# GEN_AI_SEMCONV (lugos.otel._domain.spans)
GEN_AI_SEMCONV = ...

# Attributes (lugos.otel._domain.ports)
Attributes = Mapping[str, JsonValue]

# Counter (lugos.otel._domain.ports)
class Counter(Protocol):
    """A counter of the caller's meter."""
    def add(self, amount: int | float, attributes: Mapping[str, str] | None = ...) -> None:
        """Add `amount` with `attributes`."""
        ...

# Evaluation (lugos.otel._domain.evaluation)
class Evaluation(Protocol):
    """The fields of a feedback record that the evaluation event reads; None when absent."""
    @property
    def name(self) -> str:
        """The scorer's name."""
        ...
    
    @property
    def value(self) -> float | None:
        """The score."""
        ...
    
    @property
    def label(self) -> str | None:
        """The score's label."""
        ...
    
    @property
    def explanation(self) -> str | None:
        """The judge's explanation: content, recorded only on request."""
        ...
    
    @property
    def error(self) -> str | None:
        """The not-scored code."""
        ...
    
    @property
    def response_id(self) -> str | None:
        """The scored model response's id."""
        ...

# EvaluationEvent (lugos.otel._domain.evaluation)
@dataclass(frozen=True, slots=True, kw_only=True)
class EvaluationEvent:
    """A log-based event: the caller emits it through its own Logs API."""
    name: Literal["gen_ai.evaluation.result"]
    attributes: Mapping[str, str | int | float]
    ...

# Histogram (lugos.otel._domain.ports)
class Histogram(Protocol):
    """A histogram of the caller's meter."""
    def record(self, amount: int | float, attributes: Mapping[str, str] | None = ...) -> None:
        """Record `amount` with `attributes`."""
        ...

# Meter (lugos.otel._domain.ports)
class Meter(Protocol):
    """The caller's meter, as OpenTelemetry's Python API defines it; lugos creates only these."""
    def create_counter(self, name: str, unit: str = ..., description: str = ...) -> Counter:
        """Create a counter."""
        ...
    
    def create_histogram(self, name: str, unit: str = ..., description: str = ..., *, explicit_bucket_boundaries_advisory: Sequence[float] | None = ...) -> Histogram:
        """Create a histogram with its bucket advice."""
        ...

# Prompt (lugos.otel._domain.spans)
@dataclass(frozen=True, slots=True, kw_only=True)
class Prompt:
    """The caller's prompt name and version, recorded on each `chat` span only."""
    name: str
    version: str
    ...

# Redact (lugos.otel._domain.spans)
Redact = Callable[[str, RedactWhere], str]

# RedactWhere (lugos.otel._domain.spans)
RedactWhere = Literal["user", "assistant", "tool.arguments", "tool.result"]

# RunAttributes (lugos.otel._runtime.traced)
RunAttributes = Mapping[str, str | int | float | bool]

# Span (lugos.otel._domain.ports)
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

# SpanKind (lugos.otel._domain.ports)
SpanKind = Literal["internal", "client"]

# TextMapPropagator (lugos.otel._domain.ports)
class TextMapPropagator(Protocol):
    """The caller's propagator, for example a W3C Trace Context one."""
    def inject(self, carrier: MutableMapping[str, str], span: Span, /) -> None:
        """Write the context of `span` into `carrier`."""
        ...

# TraceCarrier (lugos.otel._runtime.carrier)
class TraceCarrier:
    """One run's carrier; `trace_carrier` makes one. One carrier serves one run at a time."""
    def __init__(self, propagator: TextMapPropagator) -> None:
        """Keep the caller's propagator; use `trace_carrier`."""
        ...
    
    def headers(self) -> dict[str, str]:
        """Return what the propagator writes for the run's current span.

        That span is the open `chat` span, else the agent span; `{}` before the run fills the
        carrier and after it ends.
        """
        ...
    
    def set(self, span: Span | None) -> None:
        """Set the run's current span: the traced agent's, as it folds each event."""
        ...

# TraceableAgent (lugos.otel._runtime.traced)
class TraceableAgent(Protocol):
    """What `traced_agent` wraps: an `Agent`, a traced one, or any object that runs like one."""
    @property
    def name(self) -> str:
        """The agent's name."""
        ...
    
    def run(self, input: RunInput | None = ..., *, context: object = ..., signal: AbortSignal | None = ..., model: ModelPort | None = ..., resume: SerializedRunState | None = ..., approvals: Approvals | None = ..., conversation: Conversation | None = ..., durable: SavePort | None = ...) -> RunHandle:
        """Start a run; nothing happens until its handle is iterated or awaited."""
        ...

# TracedAgent (lugos.otel._runtime.traced)
class TracedAgent:
    """An agent whose runs record spans of the GenAI semantic conventions, derived from events."""
    def __init__(self, agent: TraceableAgent, tracer: Tracer, clock: Clock, parent: Span | None, content: Literal["none", "span"], agent_id: str | None, prompt: Prompt | None, redact: Redact | None, meter: Meter | None, run_attributes: Callable[[Mapping[str, object]], RunAttributes] | None, carrier: Callable[[Mapping[str, object]], TraceCarrier | None] | None) -> None:
        """Keep the inner agent and the options; use `traced_agent`."""
        ...
    
    @property
    def name(self) -> str:
        """The inner agent's name."""
        ...
    
    def run(self, input: RunInput | None = ..., *, context: object = ..., signal: AbortSignal | None = ..., model: ModelPort | None = ..., resume: SerializedRunState | None = ..., approvals: Approvals | None = ..., conversation: Conversation | None = ..., durable: SavePort | None = ...) -> RunHandle:
        """Run the inner agent with the same options, tracing its events.

        Closing the iteration early aborts the inner run through a signal of the traced agent's
        own, never the caller's `signal`, and folds the rest of its events so that every span ends.
        """
        ...

# Tracer (lugos.otel._domain.ports)
class Tracer(Protocol):
    """The caller's tracer, from its own provider: lugos has no default one."""
    def start_span(self, name: str, *, parent: Span | None, kind: SpanKind, attributes: Attributes, start_time: int) -> Span:
        """Start a span, the child of `parent` or a root; `start_time` is in nanoseconds."""
        ...

# evaluation_event (lugos.otel._domain.evaluation)
def evaluation_event(record: Evaluation, *, content: Literal["none", "event"] = ..., redact: Redact | None = ...) -> EvaluationEvent:
    """Return the `gen_ai.evaluation.result` event of `record`.

    `error.type` is one of the four not-scored codes, any other value `_OTHER`. With
    `content="event"` the explanation is recorded too, as `redact(explanation, "assistant")` when
    `redact` is given (ADR 0020, section 6).
    """
    ...

# trace_carrier (lugos.otel._runtime.carrier)
def trace_carrier(propagator: TextMapPropagator) -> TraceCarrier:
    """Return a carrier writing through `propagator`, the caller's, such as a W3C one."""
    ...

# traced_agent (lugos.otel._runtime.traced)
def traced_agent(agent: TraceableAgent, *, tracer: Tracer, clock: Clock | None = ..., parent: Span | None = ..., content: Literal["none", "span"] = ..., agent_id: str | None = ..., prompt: Prompt | None = ..., redact: Redact | None = ..., meter: Meter | None = ..., run_attributes: Callable[[Mapping[str, object]], RunAttributes] | None = ..., carrier: Callable[[Mapping[str, object]], TraceCarrier | None] | None = ...) -> TracedAgent:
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
    ...
