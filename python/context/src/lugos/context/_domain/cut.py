# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""Where compaction cuts the planned messages (ADR 0016, section 7).

A unit is an assistant message with the messages that follow it up to the next one, so a tool call
and its results always fall on the same side of the cut.
"""

from collections.abc import Sequence
from dataclasses import dataclass

from lugos.core import AssistantMessage, Message, ProviderDataPart, SystemMessage


@dataclass(frozen=True, slots=True, kw_only=True)
class Cut:
    """The planned messages split for a summary: the head is summarised, the tail kept."""

    system: tuple[Message, ...]
    head: tuple[Message, ...]
    tail: tuple[Message, ...]


def _without_provider_data(message: Message) -> Message:
    """Return an assistant message without its provider data; any other message unchanged."""
    if not isinstance(message, AssistantMessage):
        return message
    kept = tuple(part for part in message.content if not isinstance(part, ProviderDataPart))
    return AssistantMessage(content=kept)


def cut(messages: Sequence[Message], keep_steps: int, chunk_steps: int) -> Cut | None:
    """Split `messages`, or None when the head holds no unit.

    The head holds the first `floor((S - keep_steps) / chunk_steps) * chunk_steps` of the `S` units
    and every non-system message before them; the tail, the rest without provider data.
    """
    starts = [at for at, message in enumerate(messages) if isinstance(message, AssistantMessage)]
    units = (len(starts) - keep_steps) // chunk_steps * chunk_steps
    if units <= 0 or units >= len(starts):
        return None
    before = messages[: starts[units]]
    return Cut(
        system=tuple(message for message in before if isinstance(message, SystemMessage)),
        head=tuple(message for message in before if not isinstance(message, SystemMessage)),
        tail=tuple(map(_without_provider_data, messages[starts[units] :])),
    )
