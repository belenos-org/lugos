# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""Retrieved passages, read from `tool.result` events (ADR 0004, section 3).

They are read through the citation shape `{ abstain, passages }`, so that evals needs no edge to
rag.
"""

from collections.abc import Mapping, Sequence
from dataclasses import dataclass

from lugos.core import AgentEvent, JsonValue, ToolResultReported


@dataclass(frozen=True, slots=True, kw_only=True)
class Passage:
    """A retrieved passage, as the retrieval tool returns it."""

    id: str
    document_id: str
    content: str
    similarity: float
    source: Mapping[str, JsonValue]


def _passage(value: JsonValue) -> Passage | None:
    if not isinstance(value, dict):
        return None
    id, document_id, content = value.get("id"), value.get("documentId"), value.get("content")
    similarity, source = value.get("similarity"), value.get("source")
    if (
        isinstance(id, str)
        and isinstance(document_id, str)
        and isinstance(content, str)
        and isinstance(similarity, (int, float))
        and not isinstance(similarity, bool)
        and isinstance(source, dict)
    ):
        return Passage(
            id=id, document_id=document_id, content=content, similarity=similarity, source=source
        )
    return None


def _unwrap_edited(output: JsonValue) -> JsonValue:
    """Return the tool's output of an edited result `{ editedInput, output }`."""
    if isinstance(output, dict) and "editedInput" in output and "output" in output:
        return output["output"]
    return output


def retrieved_passages(
    events: Sequence[AgentEvent], tool: str | None = None
) -> list[Passage] | str:
    """Return the passages of every value result of `tool`, or why they cannot be known.

    Without `tool`, any tool whose result has the citation shape counts. A truncated result,
    which may hide a passage, or a malformed passage makes the passages unknown (the reason is
    returned), so that a hidden passage can never pass.
    """
    passages: list[Passage] = []
    for event in events:
        if not isinstance(event, ToolResultReported) or event.result.kind != "value":
            continue
        if tool is not None and event.result.name != tool:
            continue
        output = _unwrap_edited(event.result.output)
        if not isinstance(output, dict):
            continue
        if output.get("truncated") is True:
            return f"the result of tool {event.result.name} was truncated"
        found = output.get("passages")
        if not isinstance(output.get("abstain"), bool) or not isinstance(found, list):
            continue
        for item in found:
            passage = _passage(item)
            if passage is None:
                return "a retrieved passage is malformed"
            passages.append(passage)
    return passages
