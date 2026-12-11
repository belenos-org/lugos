# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""The SDK's texts of odd replies and the carried rounds, where M22's judgment found Python apart.

Rust was aligned in M22 T9 (`lugos-ftj`). The reference's SDK client (`@a2a-js/sdk` 1.3.0) builds
its errors with ECMAScript's `String()`: an array's items joined by commas (a `null` item empty),
an object `[object Object]`, and its own text "An unexpected error occurred." when the message is
absent or `null`; it reads a non-2xx body's `jsonrpc` by truthiness. A carried round of 2^64 or
more is refused as a carry lugos did not write (D-56).
"""

import json

from lugos.a2a._domain.jsonrpc import WireError, read_reply
from lugos.a2a._domain.rounds import Send, start_of
from lugos.core import JsonValue, ToolError
from lugos.testing import OfflineTestCase

FOREIGN = "the A2A call’s carry is not one lugos wrote"  # noqa: RUF001 (the reference's)


def failure(status: int, body: JsonValue) -> str:
    """Return the text of the error `read_reply` raises for `body` answered with `status`."""
    try:
        read_reply(status, json.dumps(body), 1)
    except WireError as error:
        return str(error)
    raise AssertionError("no error")


def error(*message: JsonValue, code: int = -32001) -> JsonValue:
    """Return a JSON-RPC error reply to id 1, with the message given, if any."""
    fields: dict[str, JsonValue] = {"code": code}
    for text in message:
        fields["message"] = text
    return {"jsonrpc": "2.0", "id": 1, "error": fields}


class ReferenceTextsTest(OfflineTestCase):
    """lugos.a2a's texts and rounds, against the reference's."""

    def test_odd_replies(self) -> None:
        """Given JSON-RPC errors whose message is absent, null, empty, an array, an object, a
        boolean or a large number, error bodies whose jsonrpc is "", 0, 1, [] or {}, and ids that
        are null, an array or an object, when each reply is read, then its text is the SDK's
        """
        unexpected = "TaskNotFoundError: An unexpected error occurred."
        self.assertEqual(failure(200, error()), unexpected)
        self.assertEqual(failure(200, error(None)), unexpected)
        self.assertEqual(failure(200, error("")), "TaskNotFoundError: ")
        listed = error([1, None, "a", [2, 3], {"b": 1}, True])
        self.assertEqual(failure(200, listed), "TaskNotFoundError: 1,,a,2,3,[object Object],true")
        self.assertEqual(failure(200, error({"why": 1})), "TaskNotFoundError: [object Object]")
        self.assertEqual(failure(200, error(False)), "TaskNotFoundError: false")
        self.assertEqual(failure(200, error(1e21, code=-32000)), "JsonRpcTransportError: 1e+21")
        self.assertEqual(failure(200, error(2.0, code=-32000)), "JsonRpcTransportError: 2")
        for jsonrpc in ("", 0):
            body: JsonValue = {"jsonrpc": jsonrpc, "error": {"code": -32001, "message": "No."}}
            shown = f"Error: HTTP error for SendMessage! Status: 500. Response: {json.dumps(body)}"
            self.assertEqual(failure(500, body), shown, jsonrpc)
        truthy: list[JsonValue] = [1, [], {}]
        for jsonrpc in truthy:
            body = {"jsonrpc": jsonrpc, "error": {"code": -32001, "message": "No."}}
            self.assertEqual(failure(500, body), "TaskNotFoundError: No.", jsonrpc)
        mismatch = "Error: JSON-RPC response ID mismatch for method SendMessage. Expected 1, got"
        ids: list[tuple[JsonValue, str]] = [
            (None, "null"),
            ([1, None], "1,"),
            ({"a": 1}, "[object Object]"),
        ]
        for id, shown in ids:
            body = {"jsonrpc": "2.0", "id": id, "result": {}}
            self.assertEqual(failure(200, body), f"{mismatch} {shown}.", id)

    def test_carried_rounds(self) -> None:
        """Given carries whose round is 2^64, 1e20 or 2^64 as a float, when the call resumes, then
        each ends tool_failed as a carry lugos did not write (D-56); a round of 2^64 - 1 or 2.0 is
        a whole count and is sent as an integer
        """
        held: dict[str, JsonValue] = {"taskId": "t", "contextId": "c"}
        reply: JsonValue = {"reply": "Paris"}
        for round in (2**64, 1e20, float(2**64)):
            with self.subTest(round=round):
                step = start_of({"message": "Go."}, {**held, "round": round}, reply)
                self.assertEqual(step, ToolError(code="tool_failed", message=FOREIGN))
        for round, sent in ((2**64 - 1, 2**64 - 1), (2.0, 2)):
            with self.subTest(round=round):
                step = start_of({"message": "Go."}, {**held, "round": round}, reply)
                assert isinstance(step, Send)
                self.assertEqual(step.round, sent)
                self.assertIs(type(step.round), int)
