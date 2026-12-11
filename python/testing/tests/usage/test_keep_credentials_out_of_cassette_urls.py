# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/testing/test/usage/keep-credentials-out-of-cassette-urls.test.ts
"""Task: record exchanges whose URL carries a key, and commit cassettes that do not.

Some services take their key as a query parameter (docs/guides/testing.md, "HTTP through
cassettes"). `record_replay` redacts the value of `key`, `api_key`, `api-key`, `access_token` and
`token`, whatever its length, and a URL's userinfo, and the same URL still replays
(promise-py-01).
"""

from pathlib import Path

from lugos.core import HttpRequest
from lugos.testing import OfflineAsyncTestCase, find_key_like, record_replay

from ..support.http import CassetteDirs, Service, signal, text


def only_cassette(directory: Path) -> str:
    """Return the one cassette file in `directory`, as text."""
    files = list(directory.iterdir())
    assert len(files) == 1, files
    return files[0].read_text("utf-8")


class KeepCredentialsOutOfCassetteUrlsTest(OfflineAsyncTestCase):
    """Keep credentials out of cassette URLs."""

    def setUp(self) -> None:
        """Make temporary cassette folders."""
        super().setUp()
        self.dirs = CassetteDirs()
        self.addCleanup(self.dirs.cleanup)

    async def test_key_parameters(self) -> None:
        """given a URL with short values in its key, api_key, api-key, access_token and token
        parameters, when the exchange is recorded, then the cassette holds none of them and the
        same URL replays from it
        """
        directory = self.dirs.new()
        record = record_replay(directory, "record", transport=Service((200, {}, "ok")))
        url = (
            "https://api.example.invalid/v1/chat?key=AIzaShort39&API_KEY=plain-k2&api-key=plain-k3"
            "&access_token=plain-k4&token=plain-k5&api-version=2024-10-21&empty="
        )

        await record.send(HttpRequest(method="GET", url=url), signal())

        written = only_cassette(directory)
        # Whatever their length: a short key escapes the key-like scan, not its parameter's name.
        self.assertIn(
            "https://api.example.invalid/v1/chat?key=[REDACTED]&API_KEY=[REDACTED]"
            "&api-key=[REDACTED]&access_token=[REDACTED]&token=[REDACTED]&api-version=2024-10-21"
            "&empty=",
            written,
        )
        for secret in ("AIzaShort39", "plain-k2", "plain-k3", "plain-k4", "plain-k5"):
            self.assertNotIn(secret, written)
        self.assertEqual(find_key_like(written), [])
        replay = record_replay(directory, "replay")
        replayed = await replay.send(HttpRequest(method="GET", url=url), signal())
        self.assertEqual(await text(replayed), "ok")

    async def test_userinfo(self) -> None:
        """given a URL with userinfo, when the exchange is recorded, then no cassette holds the
        user or the password
        """
        directory = self.dirs.new()
        record = record_replay(directory, "record", transport=Service((200, {}, "ok")))
        url = "https://alice:hunter2-pass@api.example.invalid/v1/models"

        await record.send(HttpRequest(method="GET", url=url), signal())

        written = only_cassette(directory)
        self.assertIn("https://[REDACTED]@api.example.invalid/v1/models", written)
        self.assertNotIn("alice", written)
        self.assertNotIn("hunter2-pass", written)
        replay = record_replay(directory, "replay")
        replayed = await replay.send(HttpRequest(method="GET", url=url), signal())
        self.assertEqual(await text(replayed), "ok")
