# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""Where provider data goes back in an assistant message.

The core keeps provider-data parts first; each records in its `data` what came before it in the
reply (`text`: whether text did, `calls`: how many tool calls), and the adapter puts its `item` back
after those base items: the text block, then the tool calls, in their order.
"""

from collections.abc import Callable, Mapping, Sequence
from typing import TypeVar

from lugos.core import AssistantMessage, JsonValue, ProviderDataPart

T = TypeVar("T")


def with_provider_data(
    message: AssistantMessage,
    source: str,
    text: Sequence[T],
    calls: Sequence[T],
    rebuild: Callable[[Mapping[str, JsonValue]], T | None],
) -> list[T]:
    """Return the base items (`text`, then `calls`) with `source`'s provider data put back.

    `rebuild` returns the item to send, or None to skip one whose shape is not this format's.
    Stable: items placed at the same point keep their order.
    """
    placed: list[tuple[float, T]] = []
    for part in message.content:
        if not isinstance(part, ProviderDataPart) or part.source != source:
            continue
        data = part.data
        item = data.get("item") if isinstance(data, dict) else None
        sent = rebuild(item) if isinstance(item, dict) else None
        if sent is None or not isinstance(data, dict):
            continue
        count = data.get("calls")
        before = len(text) if data.get("text") is True else 0
        if isinstance(count, int | float) and not isinstance(count, bool):
            before += min(count, len(calls))
        placed.append((before + 0.5, sent))
    base = [(index + 1.0, item) for index, item in enumerate([*text, *calls])]
    return [item for _, item in sorted([*base, *placed], key=lambda pair: pair[0])]
