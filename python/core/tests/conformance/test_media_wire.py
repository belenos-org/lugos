# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""The wire values with media, against `conformance/fixtures/media/wire.json` (ADR 0026 §2)."""

import json
from collections.abc import Callable

from lugos.core import (
    ConversationExchange,
    JsonValue,
    LugosError,
    event_from_json,
    event_to_json,
    journal_entry_from_json,
    journal_entry_to_json,
    message_from_json,
    message_to_json,
    run_state_from_json,
    run_state_to_json,
    tool_result_from_json,
    tool_result_to_json,
)
from lugos.core._domain.json import read, write
from lugos.testing import OfflineTestCase

from ..support.media import fixture


def exchange(value: JsonValue) -> JsonValue:
    """Read and write back a conversation exchange."""
    return write(ConversationExchange, read(ConversationExchange, value, "exchange"))


ROUND_TRIPS: dict[str, Callable[[JsonValue], JsonValue]] = {
    "Message": lambda value: message_to_json(message_from_json(value)),
    "ToolResult": lambda value: tool_result_to_json(tool_result_from_json(value)),
    "AgentEvent": lambda value: event_to_json(event_from_json(value)),
    "JournalEntry": lambda value: journal_entry_to_json(journal_entry_from_json(value)),
    "ConversationExchange": exchange,
    "SerializedRunState": lambda value: run_state_to_json(run_state_from_json(value)),
}


def canonical(value: JsonValue) -> str:
    """Return the canonical text of a wire value: sorted keys, no whitespace, as the cases are."""
    return json.dumps(value, sort_keys=True, ensure_ascii=False, separators=(",", ":"))


class MediaWireTest(OfflineTestCase):
    """Every media value round-trips; every planted value is wire_invalid naming its path."""

    def test_round_trips_and_planted(self) -> None:
        """FR-PMD6: given media/wire.json (user messages with each part form, tool results of
        kind content, journal entries with outcome attached, a serialized state) and its planted
        values (a part with both data and url, one with neither, a part type audio, a kind x),
        when each is read and written back, then every value round-trips byte-equal as
        canonical JSON, and each planted value is wire_invalid naming its path
        """
        wire = fixture("wire.json")
        cases, planted = wire["cases"], wire["planted"]
        assert isinstance(cases, list) and isinstance(planted, list)
        self.assertEqual(len(cases), 10)
        for case in cases:
            assert isinstance(case, dict)
            with self.subTest(str(case["name"])):
                text = str(case["json"])
                self.assertEqual(canonical(ROUND_TRIPS[str(case["type"])](json.loads(text))), text)
        self.assertEqual(len(planted), 4)
        for case in planted:
            assert isinstance(case, dict)
            with self.subTest(str(case["name"])):
                with self.assertRaises(LugosError) as raised:
                    ROUND_TRIPS[str(case["type"])](json.loads(str(case["json"])))
                self.assertEqual(raised.exception.code, "wire_invalid")
                path = raised.exception.message.split(" must be ")[0]
                self.assertTrue(path.endswith(f".{case['field']}"), path)
