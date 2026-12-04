# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""Usage as a wire format reports it: the totals and the detail counts it sends."""

from lugos.core import JsonValue, ReportedUsage


def field_of(value: JsonValue, key: str) -> JsonValue:
    """Return the field `key` of `value` when it is an object; a `null` detail object gives None."""
    return value.get(key) if isinstance(value, dict) else None


def _count(value: JsonValue) -> int | None:
    return value if isinstance(value, int) and not isinstance(value, bool) else None


def reported_usage(
    *,
    input_tokens: JsonValue = None,
    output_tokens: JsonValue = None,
    cached_input_tokens: JsonValue = None,
    cache_write_input_tokens: JsonValue = None,
    reasoning_tokens: JsonValue = None,
) -> ReportedUsage | None:
    """Return the counts that are numbers; a count that is absent or `null` is unknown and left out.

    None when neither total is a number.
    """
    usage = ReportedUsage(
        input_tokens=_count(input_tokens),
        output_tokens=_count(output_tokens),
        cached_input_tokens=_count(cached_input_tokens),
        cache_write_input_tokens=_count(cache_write_input_tokens),
        reasoning_tokens=_count(reasoning_tokens),
    )
    return None if usage.input_tokens is None and usage.output_tokens is None else usage
