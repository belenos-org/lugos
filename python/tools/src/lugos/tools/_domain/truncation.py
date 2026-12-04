# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""The result size cap (ADR 0004, section 2).

A result whose JSON text is too large becomes a valid JSON replacement whose serialized form stays
within the cap.
"""

from typing import Literal, TypedDict

from lugos.core import JsonValue

from .json import json_text, utf8_length


class TruncatedResult(TypedDict):
    """What replaces a result whose JSON text exceeds `max_result_bytes`.

    `originalBytes` is the UTF-8 byte length of the result's JSON text, `preview` a prefix of that
    text that never splits a character. Its keys are the reference's: it is JSON the model reads.
    """

    truncated: Literal[True]
    originalBytes: int
    preview: str


def _replacement(original_bytes: int, preview: str) -> TruncatedResult:
    return {"truncated": True, "originalBytes": original_bytes, "preview": preview}


def _serialized_length(result: TruncatedResult) -> int:
    form: JsonValue = {
        "truncated": True,
        "originalBytes": result["originalBytes"],
        "preview": result["preview"],
    }
    return utf8_length(json_text(form))


MINIMUM_RESULT_BYTES = _serialized_length(_replacement(2**53 - 1, ""))
"""The smallest valid `max_result_bytes`: the serialized replacement with an empty preview and the
longest `originalBytes` a result can have (the reference's largest safe integer), so that every
replacement fits the cap.
"""


def truncate(text: str, max_bytes: int) -> TruncatedResult:
    """Return the replacement of the JSON text `text`.

    Its preview is the longest prefix that keeps the serialized replacement within `max_bytes` (at
    least `MINIMUM_RESULT_BYTES`). Escapes count at their serialized size, so quote- and
    backslash-heavy text is covered.
    """
    original_bytes = utf8_length(text)

    def fits(end: int) -> bool:
        return _serialized_length(_replacement(original_bytes, text[:end])) <= max_bytes

    # A character costs at least one byte, so the room an empty preview leaves bounds the search.
    low, high = 0, min(len(text), max_bytes - _serialized_length(_replacement(original_bytes, "")))
    while low < high:
        middle = (low + high + 1) // 2
        if fits(middle):
            low = middle
        else:
            high = middle - 1
    return _replacement(original_bytes, text[:low])
