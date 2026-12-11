# lugos-otel

> **Status: pre-alpha. Version 0.1.1 is on crates.io; this repository's code is ahead of it (the images, files and tool content of milestone M21 are not released yet).** The Rust implementation of `@lugos/otel` (milestone M15, wave 2).

## Purpose

`lugos-otel` records the spans and metrics of the GenAI semantic conventions for lugos runs, through your own OpenTelemetry objects. `traced_agent` wraps an agent: each run re-yields every event unchanged, and its events give one `invoke_agent` span, a `chat` span per model call and an `execute_tool` span per tool call, timed by your clock, with the run's token totals and outcomes. A tool call refused as `unknown_tool` or `tool_not_offered` names a tool the model made up: its span is named `execute_tool` with `gen_ai.tool.name` `_OTHER`, on the span and on `gen_ai.execute_tool.duration`, and the name the model gave is recorded as `lugos.tool.requested_name` only with `Content::Span`. With a meter it records the 14 GenAI instruments; with a `TraceCarrier` your own requests carry the run's trace context; `evaluation_event` turns a feedback record into the `gen_ai.evaluation.result` event.

The crate depends on no OpenTelemetry crate: `Tracer`, `Span`, `Meter`, `Histogram`, `Counter` and `TextMapPropagator` are traits you implement over the objects of your own setup. lugos reads no global, starts no exporter and makes no network call. Message content is recorded only with `Content::Span`, and your `redact` function sees each text first.

## Install

On crates.io: `cargo add lugos-otel`. The lugos crates are versioned together: take the same version of each.

## Example

```rust
use lugos_otel::{Evaluation, EvaluationEventOptions, evaluation_event};

let mut record = Evaluation::new("correctness");
record.value = Some(1.0);
let event = evaluation_event(&record, EvaluationEventOptions::default());
assert_eq!(event.name, "gen_ai.evaluation.result");
assert_eq!(event.attributes["gen_ai.evaluation.score.value"], 1.0);
```

## API surface

The whole surface, one line per item, is [`rust/api/otel.txt`](../api/otel.txt). The spans, metrics and attributes are the reference's: see [`@lugos/otel`](../../typescript/packages/otel/README.md) for their tables.

| Item | What it is |
|---|---|
| `traced_agent(agent, TraceOptions)` | A `TracedAgent` with the inner agent's name; its `run` and `resume` give a `TracedRun` that re-yields every event unchanged and records spans. `agent` is any `Traceable`: a name and core's `run` signature. `TracedAgent::run` takes `impl Into<RunInput>` and `Traceable::run` a `RunInput` (both took a `String` in 0.1.1: an implementation of `Traceable` changes its signature) |
| `TraceOptions::new(tracer)` | The tracer, then optional fields: `clock` (should be monotonic: the default reads the system time, which can step back, and a duration computed across such a step is recorded as 0, never wrapped), `parent`, `content` (`Content::None` by default, `Content::Span` to record the run's input and output and the tool calls' arguments and results; an image or file part of the input is recorded as `{"type": "blob", "modality": "image" or "document", "mime_type"}`, never its data or URL), `redact` (a `Redact` called with each text and its `RedactWhere`), `agent_id`, `prompt` (a `Prompt`), `meter`, `run_attributes` (a `RunAttributesFn`) and `carrier` (a `CarrierFn`) |
| `trace_carrier(propagator)` | A `TraceCarrier` whose `headers()` holds what the `TextMapPropagator` writes for the run's open chat span, else its agent span |
| `evaluation_event(&record, EvaluationEventOptions)` | The `gen_ai.evaluation.result` event (`EvaluationEvent`) of an `Evaluation` record. `EvaluationEventOptions::default()`, then optional fields: `content` (`EvaluationContent::None` by default; the judge's explanation only with `EvaluationContent::Event`) and `redact` (a `Redact`, called once with the explanation and `RedactWhere::Assistant`, since it is model output) |
| `Tracer`, `Span`, `SpanKind`, `Attributes`, `Meter`, `Histogram`, `Counter`, `MetricAttributes`, `TextMapPropagator` | The traits and values the caller implements over its own OpenTelemetry objects |
| `GEN_AI_SEMCONV` | The conventions' version these follow, `"v0.1.0"` |

## Non-goals

- No OpenTelemetry dependency, no global tracer or meter provider, no active context read: the caller passes the tracer, the meter, the parent span and the carrier.
- No content recorded by default, and no detector of secrets: redaction is the caller's function.
- No exporter, no network call of its own and no telemetry.

## Licence

CeCILL-C, as the rest of lugos: [`LICENSE`](LICENSE) (English) and [`LICENSE.fr`](LICENSE.fr) (French).
