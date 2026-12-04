# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""The default `Clock`: the system time. The only file of the core that reads it."""

import time

from .._ports.clock import Clock


class _SystemClock:
    def now(self) -> int:
        return time.time_ns() // 1_000_000


system_clock: Clock = _SystemClock()
"""Milliseconds since the Unix epoch, from the system time."""
