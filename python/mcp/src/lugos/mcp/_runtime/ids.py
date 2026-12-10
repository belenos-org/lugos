# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""Request ids unique across connections (ADR 0010, amendment of 2026-12-02).

MCP 2026-07-28 requires a retry's JSON-RPC id to differ from the first request's, and each
connection numbers its requests from 0, so a retry after a restart would repeat the first id:
each connection tags its request ids, and a cancellation's `requestId`, with its own prefix.
"""

import json
from collections.abc import Mapping

from lugos.core import JsonValue, json_text

Message = Mapping[str, JsonValue]


def _tag(tag: str, value: JsonValue) -> str:
    return tag + json_text(value)


def tagged(message: Message, tag: str) -> Message:
    """Return the request's id, and a cancellation's `requestId`, behind the connection's tag."""
    if "method" not in message:
        return message
    if "id" in message:
        return {**message, "id": _tag(tag, message["id"])}
    params = message.get("params")
    if message["method"] != "notifications/cancelled" or not isinstance(params, dict):
        return message
    if "requestId" not in params:
        return message
    return {**message, "params": {**params, "requestId": _tag(tag, params["requestId"])}}


def untagged(message: Message, tag: str) -> Message:
    """Return a response's id as the connection issued it; any other message unchanged."""
    if "method" in message or "id" not in message:
        return message
    id = message["id"]
    if not isinstance(id, str) or not id.startswith(tag):
        return message
    try:
        original = json.loads(id[len(tag) :])
    except ValueError:
        return message
    plain = isinstance(original, (str, int, float)) and not isinstance(original, bool)
    return {**message, "id": original} if plain else message
