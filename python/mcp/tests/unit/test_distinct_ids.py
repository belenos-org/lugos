# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/mcp/test/unit/distinct-ids.test.ts
"""The tagging that keeps request ids unique across connections.

The reference wraps the SDK's transport; the port writes the wire itself, so the same rules apply
to each message the connection sends and receives, and nothing else needs to pass through.
"""

from lugos.core import JsonValue
from lugos.mcp._runtime.ids import tagged, untagged
from lugos.testing import OfflineTestCase


class DistinctIdsTest(OfflineTestCase):
    """distinctIds."""

    def test_tags_and_restores(self) -> None:
        """tags request ids and cancellations, restores response ids, and passes everything else
        through to the inner transport
        """
        sent: list[dict[str, JsonValue]] = [
            {"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": "a"}},
            {"jsonrpc": "2.0", "id": "listen:0", "method": "subscriptions/listen"},
            {
                "jsonrpc": "2.0",
                "method": "notifications/cancelled",
                "params": {"requestId": 1, "reason": "aborted"},
            },
            {"jsonrpc": "2.0", "method": "notifications/cancelled"},
            {"jsonrpc": "2.0", "method": "notifications/cancelled", "params": {}},
            {"jsonrpc": "2.0", "method": "notifications/initialized"},
            {"jsonrpc": "2.0", "id": "server-1", "result": {}},
        ]
        self.assertEqual(
            [tagged(message, "T:") for message in sent],
            [
                {"jsonrpc": "2.0", "id": "T:1", "method": "tools/call", "params": {"name": "a"}},
                {"jsonrpc": "2.0", "id": 'T:"listen:0"', "method": "subscriptions/listen"},
                {
                    "jsonrpc": "2.0",
                    "method": "notifications/cancelled",
                    "params": {"requestId": "T:1", "reason": "aborted"},
                },
                {"jsonrpc": "2.0", "method": "notifications/cancelled"},
                {"jsonrpc": "2.0", "method": "notifications/cancelled", "params": {}},
                {"jsonrpc": "2.0", "method": "notifications/initialized"},
                {"jsonrpc": "2.0", "id": "server-1", "result": {}},
            ],
        )
        delivered: list[dict[str, JsonValue]] = [
            {"jsonrpc": "2.0", "id": "T:1", "result": {"ok": True}},
            {"jsonrpc": "2.0", "id": 'T:"listen:0"', "error": {"code": -1, "message": "no"}},
            {"jsonrpc": "2.0", "id": "other", "result": {}},
            {"jsonrpc": "2.0", "id": 7, "result": {}},
            {"jsonrpc": "2.0", "id": "T:null", "result": {}},
            {"jsonrpc": "2.0", "id": "T:{", "result": {}},
            {"jsonrpc": "2.0", "id": 3, "method": "ping"},
            {"jsonrpc": "2.0", "method": "notifications/message", "params": {}},
        ]
        self.assertEqual(
            [untagged(message, "T:") for message in delivered],
            [
                {"jsonrpc": "2.0", "id": 1, "result": {"ok": True}},
                {"jsonrpc": "2.0", "id": "listen:0", "error": {"code": -1, "message": "no"}},
                {"jsonrpc": "2.0", "id": "other", "result": {}},
                {"jsonrpc": "2.0", "id": 7, "result": {}},
                {"jsonrpc": "2.0", "id": "T:null", "result": {}},
                {"jsonrpc": "2.0", "id": "T:{", "result": {}},
                {"jsonrpc": "2.0", "id": 3, "method": "ping"},
                {"jsonrpc": "2.0", "method": "notifications/message", "params": {}},
            ],
        )
