# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""A save port double for core tests (M5).

It records each save with the number of events the test consumed before it, and answers `ok`,
`lost`, a failure or never at a chosen save.
"""

import asyncio
from collections.abc import AsyncIterable, Callable, Sequence
from dataclasses import dataclass
from typing import Literal, TypeAlias

from lugos.core import AgentEvent, JournalEntry, Save, SaveEntry

SaveAnswer: TypeAlias = Literal["ok", "lost", "reject", "throw", "never"]
"""How the double answers a save; `reject` and `throw` both raise from `save`."""


@dataclass(frozen=True, slots=True)
class Recorded:
    """A save, with the number of events consumed through `collect` before it was made."""

    save: Save
    yielded: int


class SavePortDouble:
    """`answer` decides each save's answer from the save and its index.

    `log` gets `save:<point>`, with `:<key>` for a journal entry.
    """

    def __init__(
        self,
        answer: Callable[[Save, int], SaveAnswer] | None = None,
        log: list[str] | None = None,
        journal: Sequence[JournalEntry] = (),
    ) -> None:
        """Start with no save."""
        self._answer = answer
        self._log = log
        self._journal = tuple(journal)
        self.saves: list[Recorded] = []
        self._yielded = 0

    @property
    def journal(self) -> Sequence[JournalEntry]:
        """The journal the run starts with."""
        return self._journal

    async def save(self, save: Save) -> Literal["ok", "lost"]:
        """Record the save and answer it."""
        answer = "ok" if self._answer is None else self._answer(save, len(self.saves))
        self.saves.append(Recorded(save, self._yielded))
        if self._log is not None:
            key = f":{save.entry.key}" if isinstance(save, SaveEntry) else ""
            self._log.append(f"save:{save.point}{key}")
        if answer in ("throw", "reject"):
            raise RuntimeError("the run store is down")
        if answer == "never":
            await asyncio.get_running_loop().create_future()
        return "lost" if answer == "lost" else "ok"

    async def collect(self, events: AsyncIterable[AgentEvent]) -> list[AgentEvent]:
        """Consume a run's events, counting them for `saves`."""
        seen: list[AgentEvent] = []
        async for event in events:
            seen.append(event)
            self._yielded += 1
        return seen
