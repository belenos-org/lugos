# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""Compaction (ADR 0016, section 7).

Once the caller's trigger holds, the head of the planned messages, cut by whole chunks of steps, is
replaced by the caller's summary in a user message. The summary is memoised by the head, so the
request prefix stays stable between two cuts.
"""

import hashlib
import inspect
from collections.abc import Awaitable, Callable, MutableMapping
from dataclasses import dataclass, replace
from typing import Protocol, TypeVar

from lugos.core import (
    MEDIA_TOKENS,
    JsonValue,
    LugosConfigError,
    Message,
    Middleware,
    ModelRequest,
    PrepareContext,
    PreparedRequest,
    ReportedUsage,
    TextPart,
    Usage,
    UserMessage,
    json_text,
    message_to_json,
    request_byte_length,
)

from .._domain.cut import cut

_T = TypeVar("_T")


class CompactionMemo(Protocol):
    """The caller's store of summaries, by key. Its lifetime and scope are the caller's.

    A `dict` fits as well: `compaction` reads and writes a `MutableMapping` by item.
    """

    def get(self, key: str, /) -> Awaitable[str | None] | str | None:
        """Return the summary stored under `key`, or None."""
        ...

    def set(self, key: str, text: str, /) -> object:
        """Store `text` under `key`; an awaitable result is awaited."""
        ...


@dataclass(frozen=True, slots=True, kw_only=True)
class CompactionView:
    """What the trigger sees: the planned messages, their size and the run's usage so far.

    `request_bytes` is the UTF-8 length of the planned messages and tools as JSON, an upper bound on
    tokens for text, each media part counted as `compaction`'s `media_tokens`.
    """

    messages: tuple[Message, ...]
    request_bytes: int
    usage: Usage


@dataclass(frozen=True, slots=True, kw_only=True)
class Summary:
    """What the summarizer returns: the summary's text and, if any, the usage it spent."""

    text: str
    usage: ReportedUsage | None = None


async def settled(value: "_T | Awaitable[_T]") -> _T:
    """Return the value itself, or what it settles with when it is awaitable."""
    if inspect.isawaitable(value):
        return await value
    return value


def _is_count(value: object) -> bool:
    return isinstance(value, int) and not isinstance(value, bool) and value >= 1


def _request_bytes(request: PreparedRequest, media_tokens: int) -> int:
    """Return the request's JSON bytes as the reference writes it, media as `media_tokens`."""
    tools: list[JsonValue] = [
        {"name": s.name, "description": s.description, "inputSchema": s.input_schema}
        for s in request.tools
    ]
    # `request_byte_length` of a model request less that of its messages-free form: the messages'.
    full = ModelRequest(messages=request.messages, tools=request.tools)
    messages = request_byte_length(full, media_tokens=media_tokens) - request_byte_length(
        replace(full, messages=())
    )
    return len(json_text({"messages": [], "tools": tools}).encode("utf-8")) + messages


def compaction(
    *,
    trigger: Callable[[CompactionView], bool],
    summarize: Callable[[tuple[Message, ...], PrepareContext], Awaitable[Summary]],
    keep_steps: int,
    chunk_steps: int,
    memo: CompactionMemo | MutableMapping[str, str],
    namespace: str | None = None,
    on_usage: Callable[[ReportedUsage, PrepareContext], object] | None = None,
    media_tokens: int = MEDIA_TOKENS,
) -> Middleware:
    """Return a middleware whose `prepare_model` replaces the head of long transcripts.

    `trigger` sees the untransformed planned messages at each step; as in the core's input bound,
    each image or file part counts `media_tokens` (default `MEDIA_TOKENS`) in `request_bytes`
    instead of its base64 `data`, an estimate, while a URL part's own bytes still count: give it the
    budget's `media_tokens`. `summarize` writes the summary of the head, given the hook context of
    that step; the head keeps its media parts, which survive only through that text. Its `usage`, if
    any, goes to `on_usage`, never to the run's budget. The last `keep_steps` steps are kept
    verbatim and the cut moves by `chunk_steps` steps, both integers >= 1. `namespace` tells apart
    two compactions sharing one `memo`. The memo key holds neither the run nor its context: a
    summarizer whose behaviour depends on them needs one memo, or one `namespace`, per tenant.
    """
    if not _is_count(keep_steps) or not _is_count(chunk_steps):
        raise LugosConfigError("compaction: keepSteps and chunkSteps must be integers ≥ 1")
    given: tuple[object, ...] = (memo, trigger, summarize)
    if any(value is None for value in given):
        raise LugosConfigError("compaction: trigger, summarize and memo are required")

    async def read(key: str) -> str | None:
        if isinstance(memo, MutableMapping):
            return memo.get(key)
        return await settled(memo.get(key))

    async def write(key: str, text: str) -> None:
        if isinstance(memo, MutableMapping):
            memo[key] = text
        else:
            await settled(memo.set(key, text))

    async def prepare(ctx: PrepareContext, request: PreparedRequest) -> PreparedRequest:
        view = CompactionView(
            messages=request.messages,
            request_bytes=_request_bytes(request, media_tokens),
            usage=ctx.usage,
        )
        parts = cut(request.messages, keep_steps, chunk_steps) if trigger(view) else None
        if parts is None:
            return request
        head: list[JsonValue] = [message_to_json(message) for message in parts.head]
        text_of_head = json_text([namespace, head])
        key = hashlib.sha256(text_of_head.encode("utf-8")).hexdigest()
        text = await read(key)
        if text is None:
            summary = await summarize(parts.head, ctx)
            text = summary.text
            await write(key, text)
            if summary.usage is not None and on_usage is not None:
                on_usage(summary.usage, ctx)
        message = UserMessage(content=(TextPart(text=text),))
        return replace(request, messages=(*parts.system, message, *parts.tail))

    return Middleware(prepare_model=prepare)
