# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""Credentials kept out of cassette URLs (promise-py-01).

A recorded URL loses its userinfo and the values of its well-known key parameters, whatever their
length, and the same URL still replays from the cassette.
"""

from pathlib import Path

from lugos.core import HttpRequest
from lugos.testing import OfflineAsyncTestCase, find_key_like, record_replay

from ..support.http import CassetteDirs, Service, signal, text

URL = (
    "https://alice:hunter2-pass@api.example.invalid/v1/chat?key=AIzaShort39&API_KEY=plain-k2"
    "&api-key=plain-k3&access_token=plain-k4&token=plain-k5&api-version=2024-10-21&empty="
)
RECORDED = (
    "https://[REDACTED]@api.example.invalid/v1/chat?key=[REDACTED]&API_KEY=[REDACTED]"
    "&api-key=[REDACTED]&access_token=[REDACTED]&token=[REDACTED]&api-version=2024-10-21&empty="
)


def only_cassette(directory: Path) -> str:
    """Return the one cassette file in `directory`, as text."""
    files = list(directory.iterdir())
    assert len(files) == 1, files
    return files[0].read_text("utf-8")


class CassetteCredentialsTest(OfflineAsyncTestCase):
    """Cassette URLs without credentials."""

    def setUp(self) -> None:
        """Make temporary cassette folders."""
        super().setUp()
        self.dirs = CassetteDirs()
        self.addCleanup(self.dirs.cleanup)

    async def test_url_credentials_redacted(self) -> None:
        """Given a URL with userinfo and short values in its key, api_key, api-key, access_token
        and token parameters, when the exchange is recorded, then the cassette holds none of them
        and the same URL replays from it
        """
        directory = self.dirs.new()
        record = record_replay(directory, "record", transport=Service((200, {}, "ok")))

        await record.send(HttpRequest(method="GET", url=URL), signal())

        written = only_cassette(directory)
        secrets = ("alice", "hunter2-pass", "AIzaShort39", "plain-k2", "plain-k3", "plain-k4")
        for secret in (*secrets, "plain-k5"):
            self.assertNotIn(secret, written)
        self.assertIn(RECORDED, written)
        self.assertEqual(find_key_like(written), [])

        replay = record_replay(directory, "replay")
        replayed = await replay.send(HttpRequest(method="GET", url=URL), signal())
        self.assertEqual(await text(replayed), "ok")
