# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/testing/test/usage/record-http-exchanges-without-secrets.test.ts
"""Task: record the HTTP exchanges of a test once, into cassettes that hold no secret.

Recording reaches a real service only through the transport it is given: here a stand-in, so the
test stays offline. find_key_like checks a text for key-like values. Replay is in
tests/usage/test_replay_recorded_http_exchanges.py.
"""

import json
from pathlib import Path

from lugos.core import HttpRequest
from lugos.testing import (
    CassetteBody,
    CassetteFileField,
    CassetteFormField,
    CassetteMultipart,
    CassetteTextField,
    OfflineAsyncTestCase,
    OfflineTestCase,
    cassette_from_json,
    find_key_like,
    record_replay,
)

from ..support.http import CassetteDirs, Service, form, signal, text


def only_cassette(directory: Path) -> str:
    """Return the one cassette file in `directory`, as text."""
    files = list(directory.iterdir())
    assert len(files) == 1, files
    return files[0].read_text("utf-8")


class RecordHttpExchangesTest(OfflineAsyncTestCase):
    """Record HTTP exchanges without secrets."""

    def setUp(self) -> None:
        """Make temporary cassette folders."""
        super().setUp()
        self.dirs = CassetteDirs()
        self.addCleanup(self.dirs.cleanup)

    async def test_secrets(self) -> None:
        """FR-K4: given recordReplay in record mode with an Authorization header and a key-like
        value, when it writes a cassette, then neither secret is in the file
        """
        directory = self.dirs.new()
        token = "sk-test0123456789abcdefABCDEF"
        key_like = "0f9e8d7c-6b5a-4f3e-9d2c-1b0a9f8e7d6c"
        # The service stand-in; in a real recording, the standard-library transport or your own.
        service = Service((200, {}, json.dumps({"echo": key_like})))
        record = record_replay(directory, "record", transport=service)

        response = await record.send(
            HttpRequest(
                method="POST",
                url="https://api.example.invalid/v1/chat",
                headers={"Authorization": f"Bearer {token}", "content-type": "application/json"},
                body=json.dumps({"secret": key_like, "prompt": "hi"}).encode(),
            ),
            signal(),
        )

        # The service and the caller see the real values; only the file is redacted.
        self.assertEqual(json.loads(await text(response)), {"echo": key_like})
        self.assertEqual(
            [sent.headers["Authorization"] for sent in service.requests], [f"Bearer {token}"]
        )
        # One file per exchange, named <nnn>-<method>-<path>.json, so they replay in order.
        self.assertEqual([path.name for path in directory.iterdir()], ["001-post-v1-chat.json"])
        written = only_cassette(directory)
        self.assertIn("api.example.invalid/v1/chat", written)
        self.assertNotIn(token, written)
        self.assertNotIn(key_like, written)
        self.assertEqual(find_key_like(written), [])

    async def test_secret_headers(self) -> None:
        """FR-AU6: given recording with authorization, api-key, x-api-key and a header listed in
        redactHeaders, when cassettes are written, then none of the values is in the files
        """
        directory = self.dirs.new()
        # Short, plain values: only header redaction can remove them, not the key-like scan.
        secrets = {
            "authorization": "Basic plain-authz",
            "api-key": "plain-api-key",
            "x-api-key": "plain-x-api-key",
            "x-tenant-secret": "plain-tenant",
        }
        record = record_replay(
            directory,
            "record",
            transport=Service((200, secrets, "ok")),
            # Header names compare without case.
            redact_headers=["X-Tenant-Secret"],
        )

        await record.send(
            HttpRequest(
                method="POST",
                url="https://api.example.invalid/v1/chat",
                headers={**secrets, "content-type": "application/json"},
                body=b"{}",
            ),
            signal(),
        )

        written = only_cassette(directory)
        cassette = cassette_from_json(json.loads(written))
        self.assertEqual(cassette.request.headers["x-tenant-secret"], "[REDACTED]")
        self.assertEqual(cassette.response.headers["x-tenant-secret"], "[REDACTED]")
        self.assertEqual(cassette.request.headers["authorization"], "[REDACTED]")
        # A body is kept as text, or as the fields of a multipart form.
        body: CassetteBody = cassette.request.body
        self.assertIsInstance(body, str)
        for value in secrets.values():
            self.assertNotIn(value, written)

    async def test_multipart(self) -> None:
        """given a multipart upload, when it is recorded, then the cassette keeps its fields
        without the boundary, and the file as its size and SHA-256 digest rather than its bytes
        """
        directory = self.dirs.new()
        record = record_replay(directory, "record", transport=Service((200, {}, "ok")))
        audio = bytes(range(256))
        headers, body = form(
            "a-boundary", [("model", "m")], [("file", "a.wav", "audio/wav", audio)]
        )

        await record.send(
            HttpRequest(
                method="POST",
                url="https://api.example.invalid/v1/audio/transcriptions",
                headers=headers,
                body=body,
            ),
            signal(),
        )

        written = only_cassette(directory)
        fields: tuple[CassetteFormField, ...] = (
            CassetteTextField(name="model", value="m"),
            CassetteFileField(
                name="file",
                filename="a.wav",
                type="audio/wav",
                size=256,
                # In groups of eight, so that the secret scan does not take the digest for a key.
                sha256="40aff2e9 d2d8922e 47afd464 8e696749 7158785f bd1da870 e7110266 bf944880",
            ),
        )
        cassette = cassette_from_json(json.loads(written))
        self.assertEqual(cassette.request.body, CassetteMultipart(multipart=fields))
        self.assertEqual(find_key_like(written), [])

    async def test_other_secrets(self) -> None:
        """given cookies, a token header, a key in the URL and a key in a form field, when the
        exchange is recorded, then none of them is in the cassette
        """
        directory = self.dirs.new()
        key = "sk-live0123456789abcdefABCDEF"
        secrets = ["session=plain-cookie", "id=plain-set-cookie", "plain-auth-token", key]
        record = record_replay(
            directory,
            "record",
            transport=Service((200, {"set-cookie": "id=plain-set-cookie"}, "ok")),
        )
        headers, body = form("b", [("prompt", "hi"), ("token", key)], [])

        await record.send(
            HttpRequest(
                method="POST",
                url=f"https://api.example.invalid/v1/upload?api_key={key}",
                headers={
                    **headers,
                    "cookie": "session=plain-cookie",
                    "x-auth-token": "plain-auth-token",
                },
                body=body,
            ),
            signal(),
        )

        written = only_cassette(directory)
        cassette = cassette_from_json(json.loads(written))
        self.assertEqual(cassette.request.headers["cookie"], "[REDACTED]")
        self.assertEqual(cassette.request.headers["x-auth-token"], "[REDACTED]")
        self.assertEqual(cassette.response.headers["set-cookie"], "[REDACTED]")
        self.assertEqual(
            cassette.request.url, "https://api.example.invalid/v1/upload?api_key=[REDACTED]"
        )
        self.assertEqual(
            cassette.request.body,
            CassetteMultipart(
                multipart=(
                    CassetteTextField(name="prompt", value="hi"),
                    CassetteTextField(name="token", value="[REDACTED]"),
                )
            ),
        )
        for secret in secrets:
            self.assertNotIn(secret, written)
        self.assertEqual(find_key_like(written), [])


class FindKeyLikeTest(OfflineTestCase):
    """find_key_like."""

    def test_find_key_like(self) -> None:
        """given texts with and without keys, when findKeyLike scans them, then it finds bearer
        tokens, sk- keys, UUID-shaped keys and long hex or base64 strings, and ignores ordinary
        text and short ids
        """
        self.assertEqual(len(find_key_like("Authorization: Bearer abcDEF123456789xyz")), 1)
        self.assertEqual(len(find_key_like("key sk-proj-AbCdEf0123456789ghij")), 1)
        self.assertEqual(
            find_key_like("secret 0f9e8d7c-6b5a-4f3e-9d2c-1b0a9f8e7d6c"),
            ["0f9e8d7c-6b5a-4f3e-9d2c-1b0a9f8e7d6c"],
        )
        self.assertEqual(len(find_key_like("k=0123456789abcdef0123456789abcdef")), 1)
        self.assertEqual(
            len(find_key_like("k=QWxhZGRpbjpvcGVuIHNlc2FtZTEyMzQ1Njc4OTBhYmNkZWY=")), 1
        )
        self.assertEqual(
            find_key_like('{"id":"chatcmpl-123","model":"m","content":"Hello, world!"}'), []
        )
