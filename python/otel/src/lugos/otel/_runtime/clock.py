# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""The default `Clock`: the system time. The only module of the package that reads it."""

import time


class SystemClock:
    """Milliseconds since the Unix epoch, from the system time."""

    def now(self) -> int:
        """Return the current time in milliseconds."""
        return time.time_ns() // 1_000_000
