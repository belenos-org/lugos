# lugos-models

> **Status: pre-alpha. Version 0.1.1 is on crates.io; this repository's code is ahead of it (the images, files and tool content of milestone M21 are not released yet).** The Rust implementation of `@lugos/models` (milestone M18, wave 3).

## Purpose

`lugos-models` wraps any `ModelPort` to make a run cheaper and sturdier, and caches the prompts your agents read. `fallback_model` moves to the next model when one fails before its first part, `routed_model` hands each model call to the model your own policy chooses, `cached_model` replays a complete reply stored in your cache at zero usage, and `rate_limited` waits for your limiter before each model call. `cached_prompt_source` keeps serving a prompt from your registry while the registry is slow or down.

Every combinator is itself a `ModelPort`, so it stands wherever a model does. lugos ships no cache store, no limiter policy and no prompt registry: you pass your own. Nothing runs in the background: a cached model's writes wait for `CachedModel::flush()` and a prompt cache's revalidations for `CachedPromptSource::refresh()`, which you drive when you choose (on a task of your executor, or after a run). A model call is aborted by dropping its stream.

## Install

On crates.io: `cargo add lugos-models`. The lugos crates are versioned together: take the same version of each.

## Example

```rust
use futures::executor::block_on;
use futures::future::{self, BoxFuture, FutureExt};
use futures::StreamExt;
use lugos_core::{BoxError, ModelPort, ModelRequest, ModelStreamPart};
use lugos_models::{CachedModelOptions, ModelCache, cached_model};
use std::collections::HashMap;
use std::sync::{Arc, Mutex};

/// Your store: a map here, a key-value service in production, with your own lifetime.
#[derive(Default)]
struct Store(Mutex<HashMap<String, Vec<ModelStreamPart>>>);

impl ModelCache for Store {
    fn get<'a>(&'a self, key: &'a str) -> BoxFuture<'a, Result<Option<Vec<ModelStreamPart>>, BoxError>> {
        future::ready(Ok(self.0.lock().unwrap().get(key).cloned())).boxed()
    }

    fn set<'a>(&'a self, key: &'a str, parts: &'a [ModelStreamPart]) -> BoxFuture<'a, Result<(), BoxError>> {
        self.0.lock().unwrap().insert(key.to_owned(), parts.to_vec());
        future::ready(Ok(())).boxed()
    }
}

# struct Provider;
# impl ModelPort for Provider {
#     fn id(&self) -> &str { "host:model" }
#     fn stream(&self, _: ModelRequest) -> futures::stream::BoxStream<'static, ModelStreamPart> {
#         let reply = serde_json::json!([
#             { "type": "text-delta", "delta": "We open at 9." },
#             { "type": "finish", "finishReason": { "unified": "stop" } },
#         ]);
#         futures::stream::iter(serde_json::from_value::<Vec<ModelStreamPart>>(reply).unwrap()).boxed()
#     }
# }
let model = cached_model(Arc::new(Provider), Arc::new(Store::default()), CachedModelOptions::default());
let first: Vec<ModelStreamPart> = block_on(model.stream(ModelRequest::default()).collect());
block_on(model.flush()); // the reply is written now
let second: Vec<ModelStreamPart> = block_on(model.stream(ModelRequest::default()).collect());
assert_eq!(first.len(), second.len()); // replayed from the store, with zero usage
```

## API surface

The whole surface, one line per item, is [`rust/api/models.txt`](../api/models.txt). The behaviour is the reference's: see [`@lugos/models`](../../typescript/packages/models/README.md).

| Item | What it is |
|---|---|
| `fallback_model(ports, FallbackOptions)` | A `FallbackModel` that tries `ports` in order and moves on only when one yields an `error` part first and `should_fall_back` (a `ShouldFallBackFn`; default: the error's `retryable` is `true`) accepts it; `on_fall_back` (an `OnFallBackFn`) is called at each switch. Its id is the first port's; no port is `config_invalid` |
| `routed_model(choose, id)` | A `RoutedModel` that hands each model call to the port `choose(request)` returns (the closure a `ChooseFn` holds); a failing `choose` gives one `error` part, and no port is called |
| `cached_model(port, cache, CachedModelOptions)` | A `CachedModel` that replays the complete reply your `ModelCache` holds under the model call's key, with zero usage, and queues the write of each new complete reply until `flush()`. `CachedModelOptions::default()`, then `key` (a `KeyFn`; default: the SHA-256 of `[port id, request]` as JSON text) and `on_error` (an `ErrorFn`, which receives a failed `get` or `set`, and a `CacheEntryInvalid` for a stored entry that is not a complete reply) |
| `rate_limited(port, limiter)` | A `RateLimited` port that waits for your `RateLimiter`'s `acquire`, reports each `finish` usage to its `record`, and calls the `Release` it returned exactly once: when the stream ends or is dropped |
| `cached_prompt_source(source, CachedPromptSourceOptions)` | A `CachedPromptSource` over your `PromptSource`: a version cached forever, a label or a bare name for `max_age_ms`, then served stale while its revalidation waits for `refresh()`; concurrent misses of one reference share one source call. `CachedPromptSourceOptions::new(max_age_ms, clock)`, then `fallback` (a `PromptFallbackFn`, for a miss whose source call fails) and `on_error` |
| `Prompt`, `PromptRef`, `PromptSource`, `PromptNotFound` | The prompt source port: the shapes of `lugos-testing`'s `PromptSourceShape`, whose contract checks your source |

## Non-goals

- No cache store, no cache lifetime, no limiter policy and no prompt registry: they are yours.
- No background work and no timer: the queued writes and revalidations run only when you drive `flush()` and `refresh()`; a cached model never flushed stores nothing. The queue has no bound: each complete reply stays in memory, with its write, until `flush()` runs it, so flush as often as your traffic needs. The clones of a `CachedModel` share the queue, and dropping every clone and every `flush()` future discards the writes still queued.
- No network call of its own. A default cache key holds an object's keys sorted, so it equals another language's key only for objects whose keys are sorted; to share a cache across languages, pass your own `key`.

## Licence

CeCILL-C, as the rest of lugos: [`LICENSE`](LICENSE) (English) and [`LICENSE.fr`](LICENSE.fr) (French).
