# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""What cached_model may store and replay (ADR 0015, section 7)."""

import math
from collections.abc import Sequence

from lugos.core import ErrorPart, FinishPart, JsonValue, ModelStreamPart, ProviderDataPart

_SCALARS = (str, int, bool, type(None))


def _is_json(value: JsonValue) -> bool:
    """Whether `value` is JSON data: a date or a NaN is not."""
    if isinstance(value, list):
        return all(map(_is_json, value))
    if isinstance(value, dict):
        return all(map(_is_json, value.values()))
    if isinstance(value, float):
        return math.isfinite(value)
    return type(value) in _SCALARS


def is_complete_reply(parts: Sequence[ModelStreamPart] | None) -> bool:
    """Whether `parts` is a complete reply worth replaying.

    A list whose only `finish` or `error` part is its last, a `finish` with unified `stop` or
    `tool-calls`, and whose every `provider-data` part holds JSON data.
    """
    if not isinstance(parts, list | tuple):
        return False
    ends = [part for part in parts if isinstance(part, FinishPart | ErrorPart)]
    return (
        len(ends) == 1
        and parts[-1] is ends[0]
        and isinstance(ends[0], FinishPart)
        and ends[0].finish_reason.unified in ("stop", "tool-calls")
        and all(_is_json(part.data) for part in parts if isinstance(part, ProviderDataPart))
    )
