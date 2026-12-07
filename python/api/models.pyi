# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# lugos.models: the declarations of __all__, from pyright --createstub (FR-LANG16).

# ModelCache (lugos.models._runtime.cached_model)
class ModelCache(Protocol):
    """The caller's store of complete replies, by key. lugos ships no store and no lifetime."""
    def get(self, key: str) -> Awaitable[Sequence[ModelStreamPart] | None]:
        """Return the reply stored under `key`, or None."""
        ...
    
    def set(self, key: str, parts: Sequence[ModelStreamPart]) -> Awaitable[None]:
        """Store a complete reply under `key`."""
        ...

# Prompt (lugos.models._runtime.prompt_source)
class Prompt(Protocol):
    """A resolved prompt: always a concrete immutable `version`, with the `label` it came by."""
    @property
    def name(self) -> str:
        """The prompt's name."""
        ...
    
    @property
    def version(self) -> str:
        """The concrete version."""
        ...
    
    @property
    def text(self) -> str:
        """The application's own trusted text."""
        ...
    
    @property
    def label(self) -> str | None:
        """The label it was resolved through, or None."""
        ...

# PromptRef (lugos.models._runtime.prompt_source)
class PromptRef(Protocol):
    """A prompt by name, and by an immutable `version` or a movable `label`, never both.

    With neither, the source decides what the name resolves to.
    """
    @property
    def name(self) -> str:
        """The prompt's name."""
        ...
    
    @property
    def version(self) -> str | None:
        """An immutable version, or None."""
        ...
    
    @property
    def label(self) -> str | None:
        """A movable label, or None."""
        ...

# PromptSource (lugos.models._runtime.prompt_source)
class PromptSource(Protocol[Ref, Got]):
    """The caller's store of prompts, which hold only the application's own trusted text."""
    async def get(self, ref: Ref, signal: AbortSignal | None = ...) -> Got:
        """Resolve `ref`.

        A missing name, version or label raises a `LugosError` coded `prompt_not_found`; a
        reference with both `version` and `label` a `LugosConfigError`; an aborted `signal` its
        reason, unwrapped.
        """
        ...

# RateLimiter (lugos.models._runtime.rate_limited)
@dataclass(frozen=True, slots=True, kw_only=True)
class RateLimiter:
    """The caller's limiter. lugos sets no rate, bucket, estimate or wait policy.

    `acquire(request, signal)` settles when the model call may start, and raises `signal.reason`
    on abort; it may return a `release`, called exactly once when the stream ends or the signal
    aborts. `record(usage, request)` receives a `finish` part's usage, when it has one, before
    that part is yielded.
    """
    acquire: Callable[[ModelRequest, AbortSignal], Awaitable[Callable[[], None] | None]]
    record: Callable[[ReportedUsage, ModelRequest], None] | None = ...

# cached_model (lugos.models._runtime.cached_model)
def cached_model(port: ModelPort, cache: ModelCache, *, key: Callable[[ModelRequest], str | Awaitable[str]] | None = ..., on_error: Callable[[BaseException], None] | None = ...) -> ModelPort:
    """Return a port that replays a stored reply instead of calling `port`.

    It stores only a complete reply (a `finish` with unified `stop` or `tool-calls` as its last
    part, JSON provider data), starts `set` when the stream ends without awaiting it, and replays
    with the `finish` usage set to zero. The default key is the SHA-256 hex of the JSON text of
    `[port.id, request]`, as the reference writes it. A failing cache, or an invalid stored entry
    (`cache_entry_invalid`), is a miss reported to `on_error`. `id` is the port's.
    """
    ...

# cached_prompt_source (lugos.models._runtime.cached_prompt_source)
def cached_prompt_source(source: PromptSource[Ref, Got], *, max_age_ms: float, clock: Clock, fallback: Callable[[Ref], Got | Awaitable[Got]] | None = ..., on_error: Callable[[BaseException], None] | None = ...) -> PromptSource[Ref, Got]:
    """Return a prompt source that caches what `source` resolves, by reference.

    A version is kept forever, a label or a bare name for `max_age_ms` (measured by `clock`), then
    served stale while one revalidation runs. Concurrent misses of one reference share one source
    call, which receives no signal: each caller races its own. `fallback(ref)`, a caller-bundled
    prompt, answers a miss whose source call fails, returned unmodified and never cached; not for
    `prompt_not_found`, `config_invalid`, or once the caller's signal aborts. `on_error` receives
    each failure no caller sees. Failures are never cached; the cache grows by one entry per
    distinct reference. Raises `LugosConfigError` unless `max_age_ms` is finite and ≥ 0.
    """
    ...

# fallback_model (lugos.models._runtime.fallback_model)
def fallback_model(ports: Sequence[ModelPort], *, should_fall_back: Callable[[object], bool] | None = ..., on_fall_back: Callable[[object, ModelPort], None] | None = ...) -> ModelPort:
    """Return a port that tries `ports` in order.

    It moves to the next port only before the first part: when the current one raises, or yields
    an `error` part first, and `should_fall_back` (by default: `retryable` is True) accepts the
    failure. After any part, the stream passes through unchanged. On abort it raises
    `signal.reason` and calls no other port. The last port's failure surfaces in its own form.
    `on_fall_back(error, port)` is called at each switch. `id` is the first port's.
    """
    ...

# rate_limited (lugos.models._runtime.rate_limited)
def rate_limited(port: ModelPort, limiter: RateLimiter) -> ModelPort:
    """Return a port that waits for `limiter.acquire` before calling `port`.

    It calls the `release` that `acquire` returns exactly once: when the stream ends in any way,
    an early `aclose()` included, or when the signal aborts, whichever comes first. `id` is the
    port's.
    """
    ...

# routed_model (lugos.models._runtime.routed_model)
def routed_model(choose: Callable[[ModelRequest], ModelPort], *, id: str) -> ModelPort:
    """Return a port that streams each model call through the port `choose(request)` returns.

    Its parts are yielded unchanged, and the chosen port receives the same signal. `choose` is
    called when the stream is first read; when it raises, the stream raises its error and no port
    is called. `id` is the caller's.
    """
    ...
