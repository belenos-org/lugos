# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""The multipart/form-data encoder (FR-LANG45, ADR 0018, section 6).

The expected parts come from the reference's transcription cassette, matched by
`lugos.testing.record_replay`, and the escaping rules from the WHATWG HTML
"multipart/form-data encoding algorithm", not from the encoder.
"""

import json
import re
from pathlib import Path

from lugos.core import AbortController, HttpRequest
from lugos.provider_http._transport.multipart import FormFile, multipart_form
from lugos.testing import OfflineAsyncTestCase, record_replay

CASSETTE = (
    Path(__file__).resolve().parents[4]
    / "typescript/packages/provider-http/test/cassettes/transcription-segments"
)
# The file the reference's transcription test uploads: its cassette keeps its size and digest.
AUDIO = b"RIFF fake audio WAVE"


class MultipartTest(OfflineAsyncTestCase):
    """A form built from the same parts as the reference's matches its cassette part by part."""

    async def test_matches_the_cassette(self) -> None:
        """FR-LANG45: given a multipart body with a text field and a file part, built from the
        parts of the reference's transcription cassette, when it is replayed against that
        cassette, then it matches part by part, in the cassette's order
        """
        recorded = json.loads(next(CASSETTE.glob("001-*.json")).read_text("utf-8"))["request"]
        parts = recorded["body"]["multipart"]
        fields: list[tuple[str, str | FormFile]] = [
            (part["name"], FormFile(content=AUDIO, filename=part["filename"], type=part["type"]))
            if "filename" in part
            else (part["name"], part["value"])
            for part in parts
        ]
        content_type, body = multipart_form(fields)

        transport = record_replay(CASSETTE, "replay")
        request = HttpRequest(
            url=recorded["url"],
            method="POST",
            headers={"content-type": content_type},
            body=body,
        )
        response = await transport.send(request, AbortController().signal)
        self.assertEqual(response.status, 200)
        names = re.findall(rb'Content-Disposition: form-data; name="([^"]*)"', body)
        self.assertEqual([name.decode() for name in names], [part["name"] for part in parts])

        # One changed field no longer matches.
        changed = [(name, "en" if name == "language" else value) for name, value in fields]
        content_type, body = multipart_form(changed)
        with self.assertRaisesRegex(RuntimeError, "transcription-segments matches POST"):
            await record_replay(CASSETTE, "replay").send(
                HttpRequest(
                    url=recorded["url"],
                    method="POST",
                    headers={"content-type": content_type},
                    body=body,
                ),
                AbortController().signal,
            )

    def test_encoding(self) -> None:
        """FR-LANG45: given names, file names and values holding quotes and line breaks, and a file
        with no media type, when the form is encoded, then names and file names escape quotes,
        CR and LF, text values end lines with CRLF, the file is application/octet-stream, and
        the boundary appears only as the delimiters
        """
        content_type, body = multipart_form(
            [
                ('a"b\nc', "x\ny\rz\r\nw"),
                ("f", FormFile(content=b"\x00--\r\n", filename='say "hi"\r\n.txt')),
            ]
        )
        match = re.fullmatch(
            r"multipart/form-data; boundary=([0-9A-Za-z'()+_,./:=?-]{1,70})", content_type
        )
        self.assertIsNotNone(match)
        boundary = match.group(1) if match else ""
        self.assertEqual(
            body,
            (
                f"--{boundary}\r\n"
                'Content-Disposition: form-data; name="a%22b%0D%0Ac"\r\n\r\n'
                "x\r\ny\r\nz\r\nw\r\n"
                f"--{boundary}\r\n"
                'Content-Disposition: form-data; name="f"; filename="say %22hi%22%0D%0A.txt"\r\n'
                "Content-Type: application/octet-stream\r\n\r\n"
            ).encode()
            + b"\x00--\r\n"
            + f"\r\n--{boundary}--\r\n".encode(),
        )
