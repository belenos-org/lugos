# lugos-context

> **Status: pre-alpha. Version 0.1.1 is on crates.io; this repository's code is ahead of it (the images, files and tool content of milestone M21 are not released yet).** The Rust implementation of `@lugos/context` (milestone M18, wave 3).

## Purpose

`lugos-context` controls what each model call sends, without forking the agent loop. Each helper returns a `Middleware` whose `prepare_model` hook receives the planned request, its messages and tools, and returns the one to send.

- **A view, never stored.** The run's transcript, its state, the events and the `RunResult` keep the untransformed request; only the model receives the rewritten one.
- **Mechanisms, not policies.** lugos ships no threshold, tokenizer, summary prompt, detector or selection rule: the trigger, the summarizer, the redaction function and the selection rule are the caller's.
- **The core checks what is sent.** A hook cannot change the system messages or offer a tool the agent lacks (`request_invalid`), and a tool hidden at a step is refused if the model calls it (`tool_not_offered`).
- **Compaction** replaces the head of the planned messages, cut by whole chunks of steps (a step is an assistant message with the messages that follow it, so a tool call and its results are never separated), with the caller's summary in a user message: `[system, summary, …tail]`. Provider data is removed from the tail. The summary is memoised by the SHA-256 of the namespace and the head, so a hit calls neither the summarizer nor `on_usage`, and the request prefix stays the same between two moves of the cut. A Rust JSON object keeps its keys sorted (divergence D-9), so a head holding a caller object whose keys are not sorted has another memo key than the reference's.
- **Redaction** applies the caller's function to the untrusted texts, string leaf by string leaf: user text, assistant text, each string of a tool call's input (written again as JSON, its keys sorted, D-9; the whole input when it is not JSON) and of a tool result's output. System messages, object keys, provider data and tool specs are never touched. Put it last.

## Install

On crates.io: `cargo add lugos-context`. The lugos crates are versioned together: take the same version of each.

## Example

Replace e-mail addresses in what the model receives, while the run keeps them:

```rust
use futures::executor::block_on;
use lugos_context::{RedactWhere, redaction};
use lugos_core::{AgentOptions, Budget, ModelStreamPart, RunOptions, define_agent};
use lugos_testing::fake_model;
use std::sync::Arc;

let reply: Vec<ModelStreamPart> = serde_json::from_value(serde_json::json!([
    { "type": "text-delta", "delta": "Your account is active." },
    { "type": "finish", "finishReason": { "unified": "stop" } },
]))?;
let model = Arc::new(fake_model(vec![reply]));
let hide = |text: &str, _: RedactWhere| text.replace("ada@example.org", "[email]");
let mut options = AgentOptions::<()>::default();
options.middleware = vec![redaction(Arc::new(hide))];
let agent = define_agent(model.clone(), Budget::new(1), options)?;
let result = block_on(agent.run("I am ada@example.org.", RunOptions::default())?.result());
assert_eq!(result.output, Some(serde_json::json!("Your account is active.")));
let sent = serde_json::to_string(&model.requests()[0].messages)?;
assert!(!sent.contains("ada@example.org"));
# Ok::<(), lugos_core::BoxError>(())
```

## API surface

The whole surface, one line per item, is [`rust/api/context.txt`](../api/context.txt). In short:

| Item | What it is |
|---|---|
| `compaction(CompactionOptions)` | The compaction middleware, or `config_invalid` when `keep_steps` or `chunk_steps` is 0 |
| `CompactionOptions::new(trigger, summarize, keep_steps, chunk_steps, memo)` | Its options: a `Trigger` that sees a `TriggerView` (the planned `messages`, `request_bytes`, the UTF-8 length of the request's JSON text, and the run's `usage`), a `Summarize` returning a `Summary` (`text` and an optional `usage`), the steps kept and the chunk the cut moves by; then `namespace`, `on_usage` (`OnUsage`), which receives the summarizer's usage with the step's hook context, never the run's budget, and `media_tokens`, what `request_bytes` counts for each image or file part instead of its base64 `data` (`None` counts core's `MEDIA_TOKENS`; give it the budget's `media_tokens`). `CompactionOptions::new` sets it to `None`, so code that builds the options with `new` compiles unchanged |
| `CompactionMemo` | The caller's store of summaries by key, `get` and `set`; `Mutex<HashMap<String, String>>` implements it |
| `tool_selection(ToolSelectionOptions)` | The tool-selection middleware: the tools a `Select` names at each step, plus `always` and `end_on`, in the agent's order; give `end_on` the agent's own end tool, and a tool chosen by the agent's `tool_choice` in `always` |
| `redaction(Redact)` | The redaction middleware; `Redact` is the caller's `Fn(&str, RedactWhere) -> String`. The text parts of a tool result's tool content are redacted as `RedactWhere::ToolResult`; image and file parts are kept as they are |
| `redact_messages(messages, redact)` | The same redaction over a transcript, for the caller's own summarizer |
| `RedactWhere` | Where a text comes from: `User`, `Assistant`, `ToolArguments` or `ToolResult` (`as_str` gives the reference's names) |

## Non-goals

- No threshold, tokenizer, summary prompt, detector, pattern or ranking: lugos provides the mechanisms, the application its policies.
- No memo store: the caller's `CompactionMemo` holds summaries, with its own lifetime and scope (per agent, per tenant, remote).
- No summarizer model: `summarize` is the caller's, typically a model call of its own.

## Licence

CeCILL-C, as the rest of lugos: [`LICENSE`](LICENSE) (English) and [`LICENSE.fr`](LICENSE.fr) (French).
