# lugos-otel (Python)

> **Status: pre-alpha.** Milestone M15, wave 2. The Python implementation of [`@lugos/otel`](https://github.com/belenos-org/lugos/blob/main/typescript/packages/otel/README.md): spans and metrics of the GenAI semantic conventions `v0.1.0`, the evaluation event and trace propagation, through the caller's own tracer, meter and propagator.

**Usage tests:** [python/otel/tests/usage/](https://github.com/belenos-org/lugos/tree/main/python/otel/tests/usage), one complete offline program per task (trace agent runs, read run outcomes from spans, record message content, redact recorded content, attach caller identity, record the prompt and token details, propagate trace context, record evaluation results, use a traced agent like any agent, bring your own tracer and meter).

## Purpose

Records OpenTelemetry spans and metrics of lugos runs, following the GenAI semantic conventions `v0.1.0`. A traced agent wraps any agent and derives its spans from the run's events, with the tracer the application supplies. Nothing is traced without it, and message content is off by default.

This package imports no OpenTelemetry package, and no other dependency than `lugos-core`. It calls a few methods of the caller's objects, named by structural protocols (`Tracer`, `Span`, `Meter`, `Counter`, `Histogram`, `TextMapPropagator`): any object with those methods works, an OpenTelemetry one through the small adapter shown below.

## Install

```sh
pip install lugos-otel lugos-core
```

It needs Python 3.11 or later. The application installs the OpenTelemetry API, SDK and exporter it wants; `lugos-otel` brings none of them.

## Example

```python runnable
import asyncio

from lugos.core import Budget, FinishPart, FinishReason, TextDeltaPart, define_agent
from lugos.otel import traced_agent
from lugos.testing import fake_model


class Span:
    """A span kept in memory; the application's tracer exports its spans instead."""

    def __init__(self, name):
        self.name, self.attributes, self.ended = name, {}, False

    def set_attributes(self, attributes, /):
        self.attributes.update(attributes)

    def set_status(self, status, /):
        self.attributes["status"] = status

    def end(self, end_time, /):
        self.ended = True


class Tracer:
    def __init__(self):
        self.spans = []

    def start_span(self, name, *, parent, kind, attributes, start_time):
        span = Span(name)
        span.set_attributes(attributes)
        self.spans.append(span)
        return span


agent = define_agent(
    name="assistant",
    model=fake_model(
        [[TextDeltaPart(delta="Hello."), FinishPart(finish_reason=FinishReason(unified="stop"))]],
        id="example:small-model",
    ),
    budget=Budget(max_steps=2),
)
tracer = Tracer()
# The traced agent is an agent: anything that takes one is traced as is.
traced = traced_agent(agent, tracer=tracer)


async def main():
    return await traced.run("Hi").result


result = asyncio.run(main())

assert result.stop_reason == "end"
assert [span.name for span in tracer.spans] == ["invoke_agent assistant", "chat small-model"]
assert all(span.ended for span in tracer.spans)
```

## With OpenTelemetry

A span's kind and status and the context that holds a parent span are the OpenTelemetry API's own types, which this package cannot name without importing it. The trace side therefore uses lugos's words: a kind is `"internal"` or `"client"`, a failed span gets `set_status("error")`, a parent is a `Span` or `None`, times are nanoseconds since the epoch, and a propagator writes a span into a carrier. The adapter is a few lines of the application's code:

- **Tracer:** `start_span(name, *, parent, kind, attributes, start_time)` calls the API tracer's `start_span` with `context=set_span_in_context(parent.inner)` when there is a parent, `kind=SpanKind.INTERNAL` or `SpanKind.CLIENT`, the attributes and the start time, and returns the span wrapped.
- **Span:** `set_attributes` and `end(end_time)` call the API span's methods of the same names; `set_status("error")` calls `set_status(StatusCode.ERROR)`. Attribute values that are lists or objects (content, only with `content="span"`) are JSON data: write them with `json.dumps` if the exporter takes strings only.
- **Propagator:** `inject(carrier, span)` calls the API's `inject(carrier, context=set_span_in_context(span.inner))`.

The meter side needs no adapter: the API's `Meter`, `Counter` and `Histogram` have the methods this package calls (`create_counter`, `create_histogram` with `explicit_bucket_boundaries_advisory`, `add`, `record`).

## API surface

Everything public is listed in `lugos.otel.__all__`; the snapshot is [python/api/otel.pyi](https://github.com/belenos-org/lugos/blob/main/python/api/otel.pyi). The spans, metrics and attributes are the reference's: see [`@lugos/otel`](https://github.com/belenos-org/lugos/blob/main/typescript/packages/otel/README.md) for their tables.

- `traced_agent(agent, *, tracer, clock=None, parent=None, content="none", agent_id=None, prompt=None, redact=None, meter=None, run_attributes=None, carrier=None)`: a `TracedAgent` with the inner agent's name, whose runs re-yield every event unchanged and record spans. `agent` is any `TraceableAgent`: a name and core's `run` signature. Leaving the events early aborts the inner run through a signal of the traced agent's own, never the caller's, and every span still ends. `clock` times the spans and metrics and should be monotonic: the default reads the system time, which can step back (an NTP correction); a duration computed across such a step is recorded as 0, never negative. An exception of the caller's `tracer`, of one of its spans, of `meter` or of one of its instruments drops that one operation, never the run: `result` still resolves and every span the tracer started is still ended.
  - `content="span"` records the run's input and output and the tool calls' arguments and results; an image or file part of the input is recorded as `{"type": "blob", "modality": "image" or "document", "mime_type"}`, never its data or URL, and `redact` sees text only; `redact`, a `Redact` called with each text and its `RedactWhere`, replaces what must not be recorded. A `redact` that raises leaves that content attribute out (fail closed) and the run goes on. A tool call refused as `unknown_tool` or `tool_not_offered` names a tool the model made up: its span is named `execute_tool` with `gen_ai.tool.name` `_OTHER`, on the span and on `gen_ai.execute_tool.duration`, and the name the model gave is recorded as `lugos.tool.requested_name` only with `content="span"`.
  - `agent_id` is recorded on every span as `gen_ai.agent.id`; `run_attributes(options)` gives the attributes of each run's agent span from the run's keyword arguments (a mapping of the ones given), and lugos's own attributes win. A user id is personal data: prefer a hashed value (`user.hash`).
  - `prompt`, a `Prompt(name, version)`, is recorded on each chat span.
  - `meter` receives the 14 instruments of `v0.1.0`, created once when `traced_agent` is called.
  - `carrier(options)` returns the run's `TraceCarrier`, which the run's spans fill.
- `trace_carrier(propagator)`: a `TraceCarrier` whose `headers()` holds what the propagator writes for the run's open chat span, else its agent span; `{}` before the run fills it and after it ends.
- `evaluation_event(record, *, content="none", redact=None)`: the `gen_ai.evaluation.result` event (`EvaluationEvent`) of a feedback record read through the `Evaluation` protocol; the judge's explanation only with `content="event"`, as `redact(explanation, "assistant")` when `redact` is given (an explanation is model output; with `content="none"` it is never called), the free-text reason never.
- `GEN_AI_SEMCONV`: the conventions' version these follow, `"v0.1.0"`.
- Protocols and aliases: `Tracer`, `Span`, `SpanKind`, `Attributes`, `TextMapPropagator`, `Meter`, `Counter`, `Histogram`, `RunAttributes`.

## Non-goals

- No OpenTelemetry dependency, no global tracer or meter provider, no active context read: the caller passes the tracer, the meter, the parent span and the carrier.
- No content recorded by default, and no detector of secrets: redaction is the caller's function.
- No exporter, no network call of its own and no telemetry.

## Licence

CeCILL-C, as the rest of lugos ([LICENSE](https://github.com/belenos-org/lugos/blob/main/python/otel/LICENSE), [LICENSE.fr](https://github.com/belenos-org/lugos/blob/main/python/otel/LICENSE.fr)).
