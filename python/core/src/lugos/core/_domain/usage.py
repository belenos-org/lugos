# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""Token counts."""

from dataclasses import dataclass

from .json import JsonValue, invalid, optional, read_bool, read_object, read_optional_int

# The camelCase key of each count, in the order the reference writes and sums them.
_COUNTS = (
    ("input_tokens", "inputTokens"),
    ("output_tokens", "outputTokens"),
    ("cached_input_tokens", "cachedInputTokens"),
    ("cache_write_input_tokens", "cacheWriteInputTokens"),
    ("reasoning_tokens", "reasoningTokens"),
)


@dataclass(frozen=True, slots=True, kw_only=True)
class Usage:
    """Tokens consumed by one model call or summed over a run.

    `estimated` is set when a count was not reported and its worst case was charged instead. The
    detail counts are subsets of the totals: cache reads and writes of `input_tokens`, reasoning of
    `output_tokens`; a detail is None when it is unknown.
    """

    input_tokens: int
    output_tokens: int
    cached_input_tokens: int | None = None
    cache_write_input_tokens: int | None = None
    reasoning_tokens: int | None = None
    estimated: bool = False


@dataclass(frozen=True, slots=True, kw_only=True)
class ReportedUsage:
    """Usage as a provider reports it in a `finish` part: any count may be missing (None)."""

    input_tokens: int | None = None
    output_tokens: int | None = None
    cached_input_tokens: int | None = None
    cache_write_input_tokens: int | None = None
    reasoning_tokens: int | None = None


@dataclass(frozen=True, slots=True, kw_only=True)
class PartialUsage:
    """Usage a tool reported, summed over one tool call: any count may be missing (None).

    `estimated` is True when a report was estimated, and None otherwise.
    """

    input_tokens: int | None = None
    output_tokens: int | None = None
    cached_input_tokens: int | None = None
    cache_write_input_tokens: int | None = None
    reasoning_tokens: int | None = None
    estimated: bool | None = None


ZERO_USAGE = Usage(input_tokens=0, output_tokens=0)


def add_usage(a: Usage, b: Usage) -> Usage:
    """Sum two usages; a detail count is summed when either side has it, the other counting 0."""

    def detail(x: int | None, y: int | None) -> int | None:
        return None if x is None and y is None else (x or 0) + (y or 0)

    return Usage(
        input_tokens=a.input_tokens + b.input_tokens,
        output_tokens=a.output_tokens + b.output_tokens,
        cached_input_tokens=detail(a.cached_input_tokens, b.cached_input_tokens),
        cache_write_input_tokens=detail(a.cache_write_input_tokens, b.cache_write_input_tokens),
        reasoning_tokens=detail(a.reasoning_tokens, b.reasoning_tokens),
        estimated=a.estimated or b.estimated,
    )


def _counts(usage: Usage | ReportedUsage | PartialUsage) -> dict[str, JsonValue]:
    counts: dict[str, JsonValue] = {}
    for field, key in _COUNTS:
        count: int | None = getattr(usage, field)
        if count is not None:
            counts[key] = count
    return counts


def usage_to_json(usage: Usage) -> dict[str, JsonValue]:
    """Return the reference's JSON form of a usage."""
    value = _counts(usage)
    if usage.estimated:
        value["estimated"] = True
    return value


def reported_usage_to_json(usage: ReportedUsage) -> dict[str, JsonValue]:
    """Return the reference's JSON form of a reported usage."""
    return _counts(usage)


def reported_usage_from_json(value: JsonValue, where: str = "usage") -> ReportedUsage:
    """Read a reported usage."""
    item = read_object(value, where)
    return ReportedUsage(
        input_tokens=read_optional_int(item, "inputTokens", where),
        output_tokens=read_optional_int(item, "outputTokens", where),
        cached_input_tokens=read_optional_int(item, "cachedInputTokens", where),
        cache_write_input_tokens=read_optional_int(item, "cacheWriteInputTokens", where),
        reasoning_tokens=read_optional_int(item, "reasoningTokens", where),
    )


def usage_from_json(value: JsonValue, where: str = "usage") -> Usage:
    """Read a usage; both totals are required."""
    read = partial_usage_from_json(value, where)
    if read.input_tokens is None or read.output_tokens is None:
        raise invalid(where, "a usage with inputTokens and outputTokens")
    return Usage(
        input_tokens=read.input_tokens,
        output_tokens=read.output_tokens,
        cached_input_tokens=read.cached_input_tokens,
        cache_write_input_tokens=read.cache_write_input_tokens,
        reasoning_tokens=read.reasoning_tokens,
        estimated=read.estimated is True,
    )


def partial_usage_to_json(usage: PartialUsage) -> dict[str, JsonValue]:
    """Return the reference's JSON form of a partial usage."""
    value = _counts(usage)
    if usage.estimated is not None:
        value["estimated"] = usage.estimated
    return value


def partial_usage_from_json(value: JsonValue, where: str = "usage") -> PartialUsage:
    """Read a partial usage."""
    reported = reported_usage_from_json(value, where)
    return PartialUsage(
        input_tokens=reported.input_tokens,
        output_tokens=reported.output_tokens,
        cached_input_tokens=reported.cached_input_tokens,
        cache_write_input_tokens=reported.cache_write_input_tokens,
        reasoning_tokens=reported.reasoning_tokens,
        estimated=optional(read_object(value, where), "estimated", where, read_bool),
    )
