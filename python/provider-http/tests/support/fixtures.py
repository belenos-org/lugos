# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""The provider's event fixtures (`driver: "code"`), read in place under `conformance/`.

A ported test that a fixture names runs its scenario as code, records each event and the result
with `Recorder`, and compares the lines with the fixture's in canonical form (FR-LANG9).
"""

import json
from collections.abc import Mapping
from pathlib import Path

from lugos.core import JsonValue, RunHandle, RunResult, event_to_json, result_to_json
from lugos.testing import canonical

EVENTS = Path(__file__).resolve().parents[4] / "conformance" / "fixtures" / "events"


def read_fixture(name: str) -> tuple[Mapping[str, JsonValue], list[str]]:
    """Return a fixture's header and its other lines in canonical form."""
    text = (EVENTS / name).read_text("utf-8")
    lines: list[JsonValue] = [json.loads(line) for line in text.splitlines() if line]
    header: Mapping[str, JsonValue] = json.loads(text.splitlines()[0])
    return header, [canonical(line) for line in lines[1:]]


class Recorder:
    """Records the events of a run, then its result, as the fixture's lines."""

    def __init__(self) -> None:
        """Start with nothing recorded."""
        self.lines: list[JsonValue] = []

    async def record(self, run: RunHandle) -> RunResult:
        """Iterate the run, record its events and its result, and return the result."""
        async for event in run:
            self.lines.append(event_to_json(event))
        result = await run.result
        self.lines.append({"result": result_to_json(result)})
        return result

    def canonical(self) -> list[str]:
        """Return the recorded lines in canonical form."""
        return [canonical(line) for line in self.lines]
