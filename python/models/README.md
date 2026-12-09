# lugos-models (Python)

> **Status: pre-alpha.** Milestone M18, wave 3. The Python implementation of [`@lugos/models`](https://github.com/belenos-org/lugos/blob/main/typescript/packages/models/README.md): `fallback_model` moves a model call to another model when one fails before its first part, `routed_model` sends each model call to the model the caller chooses, `cached_model` replays a stored reply from the caller's cache, and `rate_limited` waits for the caller's rate limiter. Each is a plain `ModelPort`. `cached_prompt_source` reads an agent's instructions from the caller's prompt source through a cache that keeps serving when the source is slow or down.

**Usage tests:** [python/models/tests/usage/](https://github.com/belenos-org/lugos/tree/main/python/models/tests/usage), one complete offline program per task (fall back to another model, route each model call to a model you choose, replay a cached reply, wait for your rate limiter, read a prompt through a cache).

## Purpose

Wraps model ports to make an agent resilient to a failing provider, with no change to the core ([ADR 0015](https://github.com/belenos-org/lugos/blob/main/docs/decisions/0015-prompts-and-model-resilience.md), section 7; [ADR 0021](https://github.com/belenos-org/lugos/blob/main/docs/decisions/0021-models-context-governance-ports.md), section 4). Each combinator returns a `ModelPort`, so it goes wherever a model goes: `define_agent(model=...)`, a per-run model, or inside another combinator.

- **Mechanisms, not policies.** No default model, fallback chain, routing rule, cache store, cache lifetime or rate: the caller lists the ports, chooses when to fall back and how to route, and brings the cache and the limiter.
- **Stateless.** A combinator keeps its state inside each `stream()` call, so one port is shared by every run, and two concurrent model calls decide apart.
- **Depends on `lugos-core` only**, and on the standard library's `hashlib` and `asyncio`.

## Install

```sh
pip install lugos-models lugos-core
```

It needs Python 3.11 or later.

## Example

```python runnable
import asyncio

from lugos.core import Budget, ErrorPart, FinishPart, FinishReason, TextDeltaPart, define_agent
from lugos.models import fallback_model
from lugos.testing import fake_model


class Overloaded(Exception):
    retryable = True  # a later attempt may succeed, as a provider adapter says


primary = fake_model([[ErrorPart(error=Overloaded("overloaded"))]], id="main:large")
backup = fake_model(
    [
        [
            TextDeltaPart(delta="Hello from the backup."),
            FinishPart(finish_reason=FinishReason(unified="stop")),
        ]
    ],
    id="backup:small",
)
switches = []
model = fallback_model(
    [primary, backup],
    on_fall_back=lambda error, port: switches.append(f"{port.id} failed: {error}"),
)
agent = define_agent(name="support", model=model, budget=Budget(max_steps=1))


async def main() -> None:
    result = await agent.run("Hi").result
    assert result.output == "Hello from the backup."
    assert switches == ["main:large failed: overloaded"]
    print(result.output)


asyncio.run(main())
```

## API surface

Everything public is listed in `lugos.models.__all__`; the snapshot is [python/api/models.pyi](https://github.com/belenos-org/lugos/blob/main/python/api/models.pyi). The behaviour is the reference's: see [`@lugos/models`](https://github.com/belenos-org/lugos/blob/main/typescript/packages/models/README.md) for the details and "What to know before using it". The reference's option objects are keyword arguments here.

- `fallback_model(ports, *, should_fall_back=None, on_fall_back=None)`: tries `ports` in order, moving on only before the first part, when the current port raises or yields an `error` part first and `should_fall_back(error)` accepts it (by default: the error's `retryable` attribute, or key for JSON data, is `True`). Never on abort: it raises `signal.reason`. `on_fall_back(error, port)` is called at each switch. The id is the first port's; an empty list raises `LugosConfigError`.
- `routed_model(choose, *, id)`: hands each model call to the port `choose(request)` returns, with the same signal, and yields its parts unchanged. When `choose` raises, the stream raises its error and no port is called.
- `cached_model(port, cache, *, key=None, on_error=None)`: replays a stored reply from your `ModelCache` with the `finish` usage set to zero. Only complete replies are stored (a last `finish` `stop` or `tool-calls`, JSON provider data); `set` is started, not awaited. The default key is the lowercase hex SHA-256 of the JSON text of `[port.id, request]`, written as the reference writes it (fields `messages`, `tools`, `toolChoice`, `responseFormat`, `maxOutputTokens`, `temperature`, `seed`, an absent one left out), so a Python key equals the reference's (`conformance/fixtures/models/cache-keys.json`). `key(request)` may return a string or an awaitable. A failing cache, or an invalid stored entry (`LugosError` coded `cache_entry_invalid`, naming the key), is a miss reported to `on_error`.
- `rate_limited(port, limiter)`: waits for your `RateLimiter` before each model call and calls the `release` it returns exactly once: when the stream ends in any way (an early `aclose()` included) or when the signal fires, whichever comes first; a `release` that raises on abort is swallowed.
- `cached_prompt_source(source, *, max_age_ms, clock, fallback=None, on_error=None)`: caches what your `PromptSource` resolves: a version forever, a label or bare name for `max_age_ms`, then served stale while one revalidation runs in the background. Concurrent misses of one reference share one source call, which receives no signal; each caller races its own. `fallback(ref)` answers an outage on a miss, never `prompt_not_found` or `config_invalid`, never after an abort, and is not cached. `max_age_ms` must be finite and ≥ 0.
- `PromptSource[Ref, Got]`: the prompt source port, a protocol generic over the reference and prompt classes it takes and gives, with `async get(ref, signal=None)`. A Python dataclass is not interchangeable with another of the same fields, so the cached source gives back your registry's own classes (divergence D-28).
- `PromptRef` and `Prompt`: protocols of read-only fields (`name`, `version`, `label`; `name`, `version`, `text`, `label`), which `lugos.testing`'s `PromptRef` and `Prompt` dataclasses and your own classes fit. A reference with both `version` and `label` raises `LugosConfigError`.
- `ModelCache`: your store, `get(key)` and `set(key, parts)`, each returning an awaitable. `cached_model` copies nothing: `set` receives the very part objects the consumer received, and a hit replays the objects `get` returns (all but `finish`). A store that keeps objects in memory, such as a `dict`, shares them with every consumer, so a consumer that mutates the JSON `data` of a `ProviderDataPart` (the parts are frozen, that value is not) changes the next replay: copy the parts in your store (`copy.deepcopy`), or serialise them, if a consumer may mutate them.
- `RateLimiter(acquire, record=None)`: `acquire(request, signal)` returns an awaitable of a `release` or None; `record(usage, request)` receives a `finish` part's usage before that part is yielded.

## Non-goals

- No default model, fallback chain, routing policy, cache store, cache lifetime, rate, bucket or wait policy.
- No prompt storage, editing, label promotion or templating, and no default label.
- No fallback after a part was yielded, and no fallback on a finish reason.
- No timer, clock or randomness of its own, no network call of its own and no telemetry.

## Licence

CeCILL-C, as the rest of lugos ([LICENSE](https://github.com/belenos-org/lugos/blob/main/python/models/LICENSE), [LICENSE.fr](https://github.com/belenos-org/lugos/blob/main/python/models/LICENSE.fr)).
