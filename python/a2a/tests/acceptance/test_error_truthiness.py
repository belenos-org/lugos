# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""The SDK's text of a non-2xx reply whose `error` is not an object (`lugos-cqb`).

The reference's SDK client (`@a2a-js/sdk` 1.3.0, `JsonRpcTransport._sendRpcRequest`) reads a
non-2xx body as a JSON-RPC error when `errorJson.jsonrpc && errorJson.error` holds, by ECMAScript
truthiness: `true`, `1`, `"x"` and any array pass, and the error's absent `code` and `message`
give `JsonRpcTransportError: An unexpected error occurred.`; `0`, `-0.0`, `""`, `false` and
`null` do not, and give the HTTP error text. Each text was read from the reference run on the
reply (11 Dec).
"""

import json

from lugos.a2a._domain.jsonrpc import WireError, read_reply
from lugos.core import JsonValue
from lugos.testing import OfflineTestCase


def failure(status: int, body: JsonValue) -> str:
    """Return the text of the error `read_reply` raises for `body` answered with `status`."""
    try:
        read_reply(status, json.dumps(body), 1)
    except WireError as error:
        return str(error)
    raise AssertionError("no error")


class ErrorTruthinessTest(OfflineTestCase):
    """A non-2xx body's `error`, read by truthiness as the SDK reads it."""

    def test_truthy_errors_that_are_not_objects(self) -> None:
        """Given non-2xx bodies whose jsonrpc is "2.0" and whose error is true, 1, "x", [] or
        [1, 2], when each reply is read, then its text is the SDK's JsonRpcTransportError with its
        own text; with an error of 0, -0.0, "", false or null, it is the HTTP error text
        """
        truthy: list[JsonValue] = [True, 1, "x", [], [1, 2]]
        for error in truthy:
            body: JsonValue = {"jsonrpc": "2.0", "error": error}
            with self.subTest(error=error):
                expected = "JsonRpcTransportError: An unexpected error occurred."
                self.assertEqual(failure(500, body), expected)
        falsy: list[JsonValue] = [0, -0.0, "", False, None]
        http = "Error: HTTP error for SendMessage! Status: 500. Response:"
        for error in falsy:
            body = {"jsonrpc": "2.0", "error": error}
            with self.subTest(error=error):
                self.assertEqual(failure(500, body), f"{http} {json.dumps(body)}")
