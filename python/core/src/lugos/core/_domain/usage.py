# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""Token counts."""

from dataclasses import dataclass

from .json import JsonObject, JsonValue, read, write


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


def usage_to_json(usage: Usage) -> JsonObject:
    """Return the reference's JSON form of a usage."""
    return write(Usage, usage)


def usage_from_json(value: JsonValue, where: str = "usage") -> Usage:
    """Read a usage; both totals are required."""
    return read(Usage, value, where)


def reported_usage_to_json(usage: ReportedUsage) -> JsonObject:
    """Return the reference's JSON form of a reported usage."""
    return write(ReportedUsage, usage)


def reported_usage_from_json(value: JsonValue, where: str = "usage") -> ReportedUsage:
    """Read a reported usage."""
    return read(ReportedUsage, value, where)


def partial_usage_to_json(usage: PartialUsage) -> JsonObject:
    """Return the reference's JSON form of a partial usage."""
    return write(PartialUsage, usage)


def partial_usage_from_json(value: JsonValue, where: str = "usage") -> PartialUsage:
    """Read a partial usage."""
    return read(PartialUsage, value, where)
