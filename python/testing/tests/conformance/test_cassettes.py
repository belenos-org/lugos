# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""The reference's cassettes, read in place (ADR 0018, section 4): their wire form, and replay.

The provider's ported tests (T9b) replay them through a provider; these replay each cassette's own
request, so that every cassette folder of the reference is known to load and match in Python.
"""

import json
import math
import struct
from pathlib import Path

from lugos.core import HttpRequest, JsonValue, LugosError
from lugos.testing import (
    Cassette,
    CassetteFileField,
    CassetteMultipart,
    OfflineAsyncTestCase,
    canonical,
    cassette_from_json,
    cassette_to_json,
    record_replay,
)

from ..support.http import form, signal, text

ROOT = Path(__file__).resolve().parents[4]
WIRE = ROOT / "conformance" / "fixtures" / "wire" / "cassette.json"
CASSETTES = ROOT / "typescript" / "packages" / "provider-http" / "test" / "cassettes"


def tone_wav(seconds: int = 1, rate: int = 16_000, frequency: int = 440) -> bytes:
    """Return one second of a 440 Hz tone, the audio of the reference's live case."""
    samples = seconds * rate
    data = bytearray(44 + samples * 2)
    struct.pack_into(
        "<4sI4s4sIHHIIHH4sI",
        data,
        0,
        b"RIFF",
        36 + samples * 2,
        b"WAVE",
        b"fmt ",
        16,
        1,
        1,
        rate,
        rate * 2,
        2,
        16,
        b"data",
        samples * 2,
    )
    for index in range(samples):
        sample = math.sin(2 * math.pi * frequency * index / rate)
        # JavaScript's Math.round rounds halves up.
        struct.pack_into("<h", data, 44 + index * 2, math.floor(sample * 0.3 * 32_767 + 0.5))
    return bytes(data)


# The files the reference's tests upload, by the digest their cassettes keep.
UPLOADS = {
    "8d37cf4f 174f6576 b4dcb7a0 f82feaba c95b862e b51d7ae8 1f2bd255 16db3793": (
        b"RIFF fake audio WAVE"
    ),
    "f31f6f0b 2eb86eec 840ab24f 1d129485 6e9236a4 724cd18c 23281948 1578b417": tone_wav(),
}


def own_request(cassette: Cassette) -> HttpRequest:
    """Rebuild the request a cassette records: its text body, or its form with the file."""
    recorded = cassette.request
    body = recorded.body
    if not isinstance(body, CassetteMultipart):
        return HttpRequest(method=recorded.method, url=recorded.url, body=body.encode())
    fields = [
        (part.name, part.value)
        for part in body.multipart
        if not isinstance(part, CassetteFileField)
    ]
    files = [
        (part.name, part.filename, part.type, UPLOADS[part.sha256])
        for part in body.multipart
        if isinstance(part, CassetteFileField)
    ]
    headers, content = form("lugos-python", fields, files)
    return HttpRequest(method=recorded.method, url=recorded.url, headers=headers, body=content)


def cassette_files(folder: Path) -> list[Path]:
    """Return the cassette files of a folder, `<nnn>-<method>-<path>.json`, in replay order."""
    return sorted(path for path in folder.glob("*.json") if path.name[:3].isdigit())


def is_cassette(path: Path) -> bool:
    """Tell whether a JSON file holds a cassette."""
    try:
        cassette_from_json(json.loads(path.read_text("utf-8")))
    except LugosError:
        return False
    return True


def folders() -> list[Path]:
    """Return every folder of cassette files under the reference's provider tests."""
    return sorted(
        {path.parent for path in CASSETTES.rglob("*.json") if cassette_files(path.parent)}
    )


class CassetteConformanceTest(OfflineAsyncTestCase):
    """The reference's cassettes in Python."""

    def test_wire(self) -> None:
        """FR-LANG8: given the cassette cases of conformance/fixtures/wire, when each is read with
        cassette_from_json and written back with cassette_to_json, then its canonical text
        equals the case's; a value that is not a cassette raises LugosError with the code
        wire_invalid (divergence D-2)
        """
        cases = json.loads(WIRE.read_text("utf-8"))["cases"]
        self.assertEqual([case["name"] for case in cases], ["text body", "multipart body"])
        for case in cases:
            with self.subTest(case["name"]):
                value: JsonValue = json.loads(case["json"])
                self.assertEqual(
                    canonical(cassette_to_json(cassette_from_json(value))), case["json"]
                )
        with self.assertRaises(LugosError) as raised:
            cassette_from_json({"request": {"method": "GET"}, "response": {}})
        self.assertEqual(raised.exception.code, "wire_invalid")

    async def test_replay_in_place(self) -> None:
        """FR-LANG10: given every cassette folder under packages/provider-http/test/cassettes/,
        when record_replay replays each cassette's own request in place, then the recorded
        response comes back; a body with one changed field fails with an error naming the
        cassette folder, the method and the URL; and no cassette file is copied under python/
        """
        found = folders()
        self.assertGreater(len(found), 30)
        changed = 0
        for folder in found:
            with self.subTest(str(folder.relative_to(CASSETTES))):
                cassettes = [
                    cassette_from_json(json.loads(path.read_text("utf-8")))
                    for path in cassette_files(folder)
                ]
                replay = record_replay(folder, "replay")
                for cassette in cassettes:
                    response = await replay.send(own_request(cassette), signal())
                    recorded = cassette.response
                    self.assertEqual(response.status, recorded.status)
                    self.assertEqual(dict(response.headers), dict(recorded.headers))
                    self.assertEqual(await text(response), recorded.body)

                first = cassettes[0].request
                if isinstance(first.body, str) and first.body.startswith("{"):
                    body = json.loads(first.body)
                    body[next(iter(body))] = "changed"
                    request = HttpRequest(
                        method=first.method, url=first.url, body=json.dumps(body).encode()
                    )
                    with self.assertRaises(RuntimeError) as raised:
                        await record_replay(folder, "replay").send(request, signal())
                    self.assertEqual(
                        str(raised.exception),
                        f"recordReplay: no cassette in {folder} matches {first.method} {first.url}",
                    )
                    changed += 1
        self.assertGreater(changed, 20)

        python = ROOT / "python"
        copies = [
            path
            for path in python.rglob("*.json")
            if not any(part.startswith(".") for part in path.relative_to(python).parts)
            and is_cassette(path)
        ]
        self.assertEqual(copies, [])
