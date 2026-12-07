# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""The reference's JSON forms of the desk's inputs, as the audit fixtures hold them."""

from lugos.core import JsonValue, approval_answer_from_json
from lugos.hitl import AnswerInput, RecordOptions


def record_options(value: JsonValue) -> RecordOptions:
    """Read the reference's `RecordOptions`."""
    assert isinstance(value, dict)
    assignees, ttl, asker = value["assignees"], value["ttlMs"], value.get("asker")
    assert isinstance(assignees, list) and isinstance(ttl, int)
    assert asker is None or isinstance(asker, str)
    return RecordOptions(assignees=[str(name) for name in assignees], ttl_ms=ttl, asker=asker)


def answer_input(value: JsonValue) -> AnswerInput:
    """Read the reference's `AnswerInput`: an approval answer with its `actor`."""
    assert isinstance(value, dict)
    actor = value["actor"]
    assert isinstance(actor, str)
    answer = {key: item for key, item in value.items() if key != "actor"}
    return AnswerInput(actor=actor, answer=approval_answer_from_json(answer))
