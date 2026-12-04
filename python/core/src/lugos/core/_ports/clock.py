# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""The sources of time and ids."""

from typing import Protocol


class Clock(Protocol):
    """The source of time."""

    def now(self) -> int:
        """Return milliseconds since the Unix epoch."""
        ...


class IdGen(Protocol):
    """The source of ids: runs, messages and approval requests."""

    def next(self) -> str:
        """Return a new id."""
        ...
