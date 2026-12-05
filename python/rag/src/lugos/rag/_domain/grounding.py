# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""What the grounding guard decides from (ADR 0006, section 8), as the reference's.

The passage ids a run retrieved, read from the tool parts of its transcript, and the cited ids
that are not among them.
"""

from collections.abc import Sequence

from lugos.core import JsonValue, Message, ToolMessage

from .json import quoted


def _passage_ids(output: JsonValue) -> list[str]:
    """Return the ids of one result's passages, when it has the citation shape.

    The shape is `{ abstain, passages }`; an edited result `{ editedInput, output }` carries the
    tool's output in `output`.
    """
    if isinstance(output, dict) and "editedInput" in output and "output" in output:
        output = output["output"]
    if not isinstance(output, dict) or not isinstance(output.get("abstain"), bool):
        return []
    passages = output.get("passages")
    if not isinstance(passages, list):
        return []
    return [
        id
        for passage in passages
        if isinstance(passage, dict) and isinstance(id := passage.get("id"), str)
    ]


def retrieved_ids(messages: Sequence[Message], tool: str) -> set[str]:
    """Return the ids of the passages that the results of `tool` returned in `messages`.

    A result without the citation shape, such as a truncated one, an error or a denial, retrieves
    nothing: a hidden passage can never ground a citation.
    """
    return {
        id
        for message in messages
        if isinstance(message, ToolMessage)
        for part in message.content
        if part.name == tool
        for id in _passage_ids(part.output)
    }


def ungrounded(cited: Sequence[str], retrieved: set[str]) -> list[str]:
    """Return the distinct cited ids that were not retrieved, in the order they are first cited."""
    return [id for id in dict.fromkeys(cited) if id not in retrieved]


def grounding_feedback(ids: Sequence[str], tool: str) -> str:
    """Return the default guidance: it names the ungrounded ids, quoted as JSON strings."""
    return (
        f"Your reply cites passage ids that no {tool} result returned in this run:"
        f" {', '.join(quoted(id) for id in ids)}. Cite only passage ids from an earlier {tool}"
        " result, or abstain."
    )
