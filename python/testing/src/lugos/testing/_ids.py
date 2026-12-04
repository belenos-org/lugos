# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""Deterministic ids."""

from lugos.core import IdGen


class _SequentialIds:
    def __init__(self, prefix: str) -> None:
        self._prefix = prefix
        self._count = 0

    def next(self) -> str:
        self._count += 1
        return f"{self._prefix}{self._count}"


def sequential_ids(prefix: str = "id-") -> IdGen:
    """Ids `<prefix>1`, `<prefix>2`, … in every language."""
    return _SequentialIds(prefix)
