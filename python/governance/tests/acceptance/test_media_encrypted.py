# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""Encrypted stores with media (M21, ADR 0026 §5; ADR 0025 §4, §5 and §7).

`encrypted` seals a conversation input of parts and a journal entry's tool content whole, and
opens them to the same parts; a text exchange is sealed as before. The reference's sealed media
store, `conformance/fixtures/media/sealed.json`, opens in Python to its clear records. Test keys
are drawn at run time, but for the reference's store, whose test key the fixture shows.
"""

import json
from dataclasses import dataclass, fields, is_dataclass
from pathlib import Path

from lugos.core import (
    Attached,
    ContentPart,
    Conversation,
    ConversationExchange,
    FilePart,
    ImagePart,
    JournalEntry,
    JsonValue,
    Lease,
    RunEnd,
    RunFinished,
    RunStarted,
    RunStatus,
    TextPart,
    Tool,
    ToolContext,
    journal_entry_from_json,
    part_from_json,
    part_to_json,
    run_end_from_json,
    run_record_to_json,
    tool_content,
)
from lugos.governance import AuditOptions, EncryptOptions, audited_agent, encrypted
from lugos.hitl import DurableRuns, create_approvals, memory_approval_store, memory_run_store
from lugos.testing import (
    OfflineAsyncTestCase,
    canonical,
    memory_conversation_store,
    sequential_ids,
)

from ..conformance.test_sealed_interop import InputRing
from ..support.aes_gcm import AesGcm
from ..support.keys import one_key, sealing
from ..support.runs import (
    LEASE_MS,
    MovableClock,
    as_int,
    as_list,
    as_object,
    as_str,
    call_turn,
    collect,
    scripted,
    text_turn,
)

SEALED = Path(__file__).resolve().parents[4] / "conformance" / "fixtures" / "media" / "sealed.json"
PNG_DATA = (
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJ"
    "RU5ErkJggg=="
)
PDF_DATA = "JVBERi0xLjQK"
SIGNED = "https://images.example.test/scan.webp?sig=SIGNED-SECRET"
INPUT: tuple[ContentPart, ...] = (
    TextPart(text="Read this scan."),
    ImagePart(media_type="image/webp", url=SIGNED),
    FilePart(media_type="application/pdf", filename="order.pdf", data=PDF_DATA),
)
CONTENT: tuple[ContentPart, ...] = (
    TextPart(text="Page 1 of the order."),
    ImagePart(media_type="image/png", data=PNG_DATA),
)
FORBIDDEN = (PNG_DATA, PDF_DATA, SIGNED, "SIGNED-SECRET", "Page 1 of the order")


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


def _held(value: object) -> str:
    """Return what an inner store holds as text: every field, recursively, by `repr`."""
    if is_dataclass(value) and not isinstance(value, type):
        return repr({f.name: _held(getattr(value, f.name)) for f in fields(value)})
    if isinstance(value, (list, tuple)):
        items: list[object] = [*value]
        return repr([_held(each) for each in items])
    return repr(value)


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

    async def test_encrypted_stores_with_media(self) -> None:
        """FR-MED10: given encrypted stores and a durable run, audited, whose input holds an image
        URL and a PDF and whose tool returns tool content, when the run ends and the stores are
        read, then the sealed conversation and journal hold no payload in clear and open to the
        same parts, and a text exchange is sealed and opened as before
        """
        keys = sealing(one_key())
        clock = MovableClock(1_000)
        inner_runs = memory_run_store(clock, opaque=True)
        inner_approvals = memory_approval_store(clock, opaque=True)
        inner_conversations = memory_conversation_store(clock)
        runs = encrypted(inner_runs, keys)
        conversations = encrypted(inner_conversations, keys)
        desk = create_approvals(
            store=encrypted(inner_approvals, keys),
            clock=clock,
            runs=DurableRuns(store=runs, ids=sequential_ids("lease-"), lease_ms=LEASE_MS),
        )

        def execute(_input: object, _ctx: ToolContext) -> object:
            return tool_content(CONTENT, {"pages": 1})

        # An external tool call is journaled, its outcome with it.
        scan = Tool[object](
            name="scan",
            description="Scans an order.",
            input_schema={"type": "object"},
            effect="external",
            execute=execute,
        )
        entries: list[object] = []
        agent = audited_agent(
            scripted([scan], [call_turn(["scan"]), text_turn("Order 7 is paid.")], clock, "m-"),
            AuditOptions(sink=entries.append, clock=clock),
        )
        events = await collect(
            agent.run(
                INPUT,
                durable=desk.durable_run(),
                conversation=Conversation(store=conversations, id="conv-1"),
            )
        )
        last, first = events[-1], events[0]
        assert isinstance(last, RunFinished) and isinstance(first, RunStarted)
        self.assertEqual(last.stop_reason, "end")
        run_id = first.run_id
        stored = _held(await inner_runs.load(run_id)) + _held(
            await inner_conversations.load("conv-1", 5)
        )
        for text in FORBIDDEN:
            self.assertNotIn(text, stored)
        self.assertNotIn(PDF_DATA, repr(entries))

        self.assertEqual(
            await conversations.load("conv-1", 5),
            [ConversationExchange(run_id=run_id, input=INPUT, output="Order 7 is paid.")],
        )
        record = await runs.load(run_id)
        assert record is not None
        self.assertIn(
            Attached(value={"pages": 1}, content=CONTENT),
            [entry.outcome for entry in record.journal],
        )

        # A text exchange: its input sealed as the JSON text of one envelope, opened as the text.
        exchange = ConversationExchange(run_id="r2", input="Is it paid?", output="Yes.")
        await conversations.append("conv-2", exchange)
        [held] = await inner_conversations.load("conv-2", 1)
        assert isinstance(held.input, str)
        envelope = as_object(json.loads(held.input))
        self.assertEqual((envelope["v"], envelope["kid"]), (1, "k1"))
        self.assertEqual(await conversations.load("conv-2", 1), [exchange])
