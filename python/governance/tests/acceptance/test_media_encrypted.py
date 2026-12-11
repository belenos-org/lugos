# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""Encrypted stores with media (M21, ADR 0026 §5; ADR 0025 §4, §5 and §7).

`encrypted` seals a conversation input of parts whole and opens it to the same parts. The
reference's sealed media store, `conformance/fixtures/media/sealed.json`, opens in Python to its
clear records. Test keys are drawn at run time, but for the reference's store, whose test key the
fixture shows.
"""

import json
from dataclasses import dataclass
from pathlib import Path

from lugos.core import (
    ContentPart,
    ConversationExchange,
    FilePart,
    ImagePart,
    JournalEntry,
    JsonValue,
    Lease,
    RunEnd,
    RunStatus,
    TextPart,
    journal_entry_from_json,
    part_from_json,
    part_to_json,
    run_end_from_json,
    run_record_to_json,
)
from lugos.governance import EncryptOptions, encrypted
from lugos.hitl import memory_run_store
from lugos.testing import OfflineAsyncTestCase, canonical, memory_conversation_store

from ..conformance.test_sealed_interop import InputRing
from ..support.aes_gcm import AesGcm
from ..support.keys import one_key, sealing
from ..support.runs import as_int, as_list, as_object, as_str

SEALED = Path(__file__).resolve().parents[4] / "conformance" / "fixtures" / "media" / "sealed.json"
PDF_DATA = "JVBERi0xLjQK"
SIGNED = "https://images.example.test/scan.webp?sig=SIGNED-SECRET"
INPUT: tuple[ContentPart, ...] = (
    TextPart(text="Read this scan."),
    ImagePart(media_type="image/webp", url=SIGNED),
    FilePart(media_type="application/pdf", filename="order.pdf", data=PDF_DATA),
)


@dataclass(frozen=True, slots=True, kw_only=True)
class SealedRun:
    """A run record as the inner store holds it: its state is a sealed JSON value."""

    run_id: str
    state: JsonValue
    status: RunStatus
    version: int
    journal: tuple[JournalEntry, ...]
    end: RunEnd | None = None
    lease: Lease | None = None


def _status(value: JsonValue) -> RunStatus:
    match value:
        case "running" | "interrupted" | "ended" as status:
            return status
        case other:
            raise AssertionError(f"expected a run status, got {other!r}")


def _input(value: JsonValue) -> str | tuple[ContentPart, ...]:
    if isinstance(value, str):
        return value
    parts = [part_from_json(each) for each in as_list(value)]
    return tuple(p for p in parts if isinstance(p, (TextPart, ImagePart, FilePart)))


def _exchange_json(exchange: ConversationExchange) -> JsonValue:
    given = exchange.input
    input: JsonValue = given if isinstance(given, str) else [_part_json(p) for p in given]
    return {"runId": exchange.run_id, "input": input, "output": exchange.output}


def _part_json(part: ContentPart) -> JsonValue:
    return part_to_json(part)


class MediaEncryptedTest(OfflineAsyncTestCase):
    """Encrypted stores with media."""

    async def test_media_encrypted(self) -> None:
        """FR-PMD12: given an encrypted store holding a conversation with a parts input and a
        journal with an attached outcome, and the reference's sealed media store
        media/sealed.json, when they are sealed and opened, then no payload is in clear in the
        sealed form, each opens to the same parts, and the reference's store opens to its records
        """
        given = as_object(json.loads(SEALED.read_text("utf-8")))
        key = as_object(given["key"])
        ring = InputRing(as_str(key["kid"]), bytes.fromhex(as_str(key["key"])))
        options = EncryptOptions(keys=ring, aead=AesGcm)
        sealed, clear = as_object(given["sealed"]), as_object(given["clear"])
        for text in (as_str(each) for each in as_list(given["forbidden"])):
            self.assertNotIn(text, json.dumps(sealed))

        inner_runs = memory_run_store(opaque=True)
        for each in as_list(sealed["runs"]):
            run = as_object(each)
            end = run.get("end")
            await inner_runs.create(
                SealedRun(
                    run_id=as_str(run["runId"]),
                    state=run["state"],
                    status=_status(run["status"]),
                    version=as_int(run["version"]),
                    journal=tuple(journal_entry_from_json(e) for e in as_list(run["journal"])),
                    end=None if end is None else run_end_from_json(end),
                )
            )
        runs = encrypted(inner_runs, options)
        opened: list[JsonValue] = []
        for each in as_list(clear["runs"]):
            record = await runs.load(as_str(as_object(each)["runId"]))
            assert record is not None
            opened.append(run_record_to_json(record))
        self.assertEqual(canonical(opened), canonical(clear["runs"]))

        inner_conversations = memory_conversation_store()
        conversations = encrypted(inner_conversations, options)
        for each in as_list(sealed["conversations"]):
            held = as_object(each)
            for exchange in as_list(held["exchanges"]):
                fields_of = as_object(exchange)
                await inner_conversations.append(
                    as_str(held["conversationId"]),
                    ConversationExchange(
                        run_id=as_str(fields_of["runId"]),
                        input=_input(fields_of["input"]),
                        output=fields_of["output"],
                    ),
                )
        for each in as_list(clear["conversations"]):
            held = as_object(each)
            loaded = await conversations.load(as_str(held["conversationId"]), 10)
            self.assertEqual(
                canonical([_exchange_json(e) for e in loaded]), canonical(held["exchanges"])
            )

        # Sealed by Python: a parts input and an attached outcome, opened to the same parts.
        own = encrypted(memory_conversation_store(), sealing(one_key()))
        await own.append("conv-1", ConversationExchange(run_id="r1", input=INPUT, output="Paid."))
        self.assertEqual(
            await own.load("conv-1", 1),
            [ConversationExchange(run_id="r1", input=INPUT, output="Paid.")],
        )
