# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""The delay before a retry: the server's Retry-After, else exponential backoff with jitter."""

import math
import re

_BASE_DELAY_MS = 500
_MAX_BACKOFF_MS = 8000
_MAX_RETRY_AFTER_MS = 60_000
_SECONDS = re.compile(r"[0-9]+(\.[0-9]+)?")


def retry_delay(attempt: int, retry_after: str | None, random: float) -> int:
    """Milliseconds to wait before retry number `attempt` (0 for the first retry).

    A `Retry-After` in seconds, up to 60 s, is honoured as is; otherwise the delay is 0.5 s doubled
    per attempt, capped at 8 s, minus up to 25 % of jitter drawn from `random`, in [0, 1). Halves
    round up, as the reference's `Math.round` does.
    """
    if retry_after is not None and _SECONDS.fullmatch(retry_after.strip()):
        seconds = float(retry_after)
        if seconds * 1000 <= _MAX_RETRY_AFTER_MS:
            return math.floor(seconds * 1000 + 0.5)
    backoff = min(_BASE_DELAY_MS * 2**attempt, _MAX_BACKOFF_MS)
    return math.floor(backoff * (1 - 0.25 * random) + 0.5)
