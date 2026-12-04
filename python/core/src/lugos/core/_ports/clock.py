# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""The sources of ids."""

from typing import Protocol


class IdGen(Protocol):
    """The source of ids: runs and messages."""

    def next(self) -> str:
        """Return a new id."""
        ...
