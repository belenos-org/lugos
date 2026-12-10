# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""SSE framing (ADR 0006, section 4): one event per frame.

The JSON text escapes line breaks, so no delta can split a frame.
"""

from lugos.core import json_text

from .events import AguiEvent, agui_event_to_json


def sse_frame(event: AguiEvent) -> bytes:
    """Return one Server-Sent Events frame: `data: `, the event's JSON text, then a blank line."""
    return f"data: {json_text(agui_event_to_json(event))}\n\n".encode()
