# lugos-otel

> **Status: pre-alpha, not published.** The Rust implementation of `@lugos/otel` (milestone M15, wave 2).

## Purpose

`lugos-otel` records the spans and metrics of the GenAI semantic conventions for lugos runs, through your own OpenTelemetry objects. `traced_agent` wraps an agent: each run re-yields every event unchanged, and its events give one `invoke_agent` span, a `chat` span per model call and an `execute_tool` span per tool call, timed by your clock, with the run's token totals and outcomes. With a meter it records the 14 GenAI instruments; with a `TraceCarrier` your own requests carry the run's trace context; `evaluation_event` turns a feedback record into the `gen_ai.evaluation.result` event.

The crate depends on no OpenTelemetry crate: `Tracer`, `Span`, `Meter`, `Histogram`, `Counter` and `TextMapPropagator` are traits you implement over the objects of your own setup. lugos reads no global, starts no exporter and makes no network call. Message content is recorded only with `Content::Span`, and your `redact` function sees each text first.

## Install

Not published yet, and the crate names are working names (TBD). Once published: `cargo add lugos-otel`. Until then, depend on it by path from this repository.

## Example

```rust
use lugos_otel::{Evaluation, EvaluationContent, evaluation_event};

let mut record = Evaluation::new("correctness");
record.value = Some(1.0);
let event = evaluation_event(&record, EvaluationContent::None);
assert_eq!(event.name, "gen_ai.evaluation.result");
assert_eq!(event.attributes["gen_ai.evaluation.score.value"], 1.0);
```

## Licence

CeCILL-C, as the rest of lugos: [`LICENSE`](LICENSE) (English) and [`LICENSE.fr`](LICENSE.fr) (French).
