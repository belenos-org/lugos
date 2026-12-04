# lugos-tools

> **Status: pre-alpha, not published.** The Rust implementation of `@lugos/tools` (milestone M15, wave 1).

## Purpose

`lugos-tools` builds core tools: `define_tool` from a JSON Schema, a check of the input and a typed `execute`, with an output check, a time limit and a result size cap; `retrying`, which runs an idempotent tool again after a failure; `todo_tool`, which keeps a plan in the transcript; and `agent_tool`, which runs a child agent inside a tool call. lugos has no timer: a time limit takes the caller's `timeout_signal`, and a retry policy the caller's `sleep`.

## Install

Not published yet, and the crate names are working names (TBD). Once published: `cargo add lugos-tools`. Until then, depend on it by path from this repository.

## Example

```rust
use futures::FutureExt;
use futures::executor::block_on;
use lugos_core::{Effect, ToolContext, ToolOutput};
use lugos_tools::{ToolDefinition, ToolInputSchema, define_tool};
use serde::Deserialize;
use serde_json::{Value, json};
use std::sync::Arc;

/// The input `execute` receives, deserialized from the checked input.
#[derive(Deserialize)]
struct Trip {
    city: String,
}

let schema = json!({
    "type": "object",
    "properties": { "city": { "type": "string" } },
    "required": ["city"],
});
let input = ToolInputSchema::new(schema, |value| {
    match value.get("city") {
        Some(Value::String(_)) => Ok(value),
        _ => Err(vec!["city must be a string".to_owned()]),
    }
});
let definition = ToolDefinition::new(
    "plan_trip",
    "Plan a trip to a city.",
    input,
    Effect::Read,
    |trip: Trip, _ctx| futures::future::ready(Ok(ToolOutput::Value(json!(trip.city)))).boxed(),
);
let tool = define_tool(definition)?;
assert_eq!(tool.spec().name, "plan_trip");

// The agent runs it; here it is called directly, as a test would.
let ctx = ToolContext::new(Arc::new(()), 1, "call-1".to_owned(), "run:1:0".to_owned());
let output = block_on(tool.execute(json!({ "city": "Lyon" }), ctx))?;
assert_eq!(output, ToolOutput::Value(json!("Lyon")));
# Ok::<(), Box<dyn std::error::Error + Send + Sync>>(())
```

## API surface

The whole surface, one line per item, is [`api/rust/tools.txt`](../../api/rust/tools.txt). In short:

| Item | What it is |
|---|---|
| `define_tool(ToolDefinition)`, `ToolDefinition`, `ToolInputSchema`, `ToolValidator`, `TruncatedResult` | A tool from a JSON Schema, a check, a typed `execute` and optional output check, approval predicate, time limit and size cap |
| `retrying(tool, RetryPolicy)` | Runs an idempotent tool again after a failure, waiting through the caller's `sleep` |
| `todo_tool(TodoOptions)`, `TodoTool` | A todo list tool and the middleware that keeps the plan in the transcript |
| `agent_tool(AgentToolOptions)` | A child agent run inside a tool call, its usage reported to the parent |

## Non-goals

- No timer and no async runtime (divergence D-7): time limits and retry delays wait on the caller's runtime.
- No schema library: a tool's schema is JSON Schema written as JSON, and its check is a function. `define_tool` refuses a schema that is not a JSON object, or whose `type` JSON Schema does not have (such as `date`: send an ISO string, `{"type": "string", "format": "date-time"}`).
- No cancellation of a running tool when a run is aborted: see `RunHandle::residual()` in `lugos-core`.

## Licence

CeCILL-C (`LICENSE`, `LICENSE.fr`).
