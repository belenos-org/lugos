# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""File-backed run and conversation stores of the test support (ADR 0018, section 5).

Each keeps one canonical JSON file per run or per conversation in a folder, so that a record
written by another language loads as it was written. `FileRunStore` follows the rules of
`MapRunStore` over its files; both pass the run-store and conversation-store contracts.
"""

from collections.abc import Iterator, MutableMapping, Sequence
from pathlib import Path
from urllib.parse import quote, unquote

from lugos.core import ConversationExchange, RunRecord, run_record_from_json, run_record_to_json
from lugos.testing import canonical

from .runs import as_list, exchange_from_json, exchange_to_json, read_json
from .stores import MapRunStore


def _file(folder: Path, key: str) -> Path:
    return folder / f"{quote(key, safe='')}.json"


class _RecordFiles(MutableMapping[str, RunRecord]):
    """Run records by run id, one canonical JSON file each."""

    def __init__(self, folder: Path) -> None:
        self._folder = folder
        folder.mkdir(parents=True, exist_ok=True)

    def __getitem__(self, run_id: str) -> RunRecord:
        path = _file(self._folder, run_id)
        if not path.exists():
            raise KeyError(run_id)
        return run_record_from_json(read_json(path))

    def __setitem__(self, run_id: str, record: RunRecord) -> None:
        _file(self._folder, run_id).write_text(
            f"{canonical(run_record_to_json(record))}\n", "utf-8"
        )

    def __delitem__(self, run_id: str) -> None:
        _file(self._folder, run_id).unlink()

    def __iter__(self) -> Iterator[str]:
        return (unquote(path.stem) for path in sorted(self._folder.glob("*.json")))

    def __len__(self) -> int:
        return len(list(self._folder.glob("*.json")))


class FileRunStore(MapRunStore):
    """A run store over a folder: `<run id>.json` holds each record in canonical JSON."""

    def __init__(self, folder: Path) -> None:
        """Keep the records in `folder`, created if missing; records already there are loaded."""
        super().__init__()
        self.records = _RecordFiles(folder)


class FileConversationStore:
    """A conversation store over a folder: `<conversation id>.json` holds its exchanges."""

    def __init__(self, folder: Path) -> None:
        """Keep the conversations in `folder`, created if missing."""
        self._folder = folder
        folder.mkdir(parents=True, exist_ok=True)

    def _read(self, conversation_id: str) -> list[ConversationExchange]:
        path = _file(self._folder, conversation_id)
        return (
            [exchange_from_json(each) for each in as_list(read_json(path))] if path.exists() else []
        )

    async def load(self, conversation_id: str, last: int) -> Sequence[ConversationExchange]:
        """Return the conversation's last `last` exchanges, in append order."""
        return self._read(conversation_id)[-last:] if last > 0 else []

    async def append(self, conversation_id: str, exchange: ConversationExchange) -> None:
        """Append one exchange, unless the conversation holds its run already."""
        held = self._read(conversation_id)
        if any(stored.run_id == exchange.run_id for stored in held):
            return
        exchanges = [exchange_to_json(each) for each in (*held, exchange)]
        _file(self._folder, conversation_id).write_text(f"{canonical(exchanges)}\n", "utf-8")
