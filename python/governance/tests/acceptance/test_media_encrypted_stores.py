# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
# It ports packages/governance/test/acceptance/media-encrypted.test.ts once the pin moves
# (ADR 0026 §7).
"""Encrypted stores with media (M20, ADR 0025 §4, §5 and §7).

`encrypted` seals a conversation input of parts and a journal entry's tool content whole, and
opens them to the same parts; a text exchange is sealed as before. Test keys are drawn at run
time.
"""

import json
from dataclasses import fields, is_dataclass

from lugos.core import (
    Attached,
    ContentPart,
    Conversation,
    ConversationExchange,
    FilePart,
    ImagePart,
    RunFinished,
    RunStarted,
    TextPart,
    Tool,
    ToolContext,
    tool_content,
)
from lugos.governance import AuditOptions, audited_agent, encrypted
from lugos.hitl import DurableRuns, create_approvals, memory_approval_store, memory_run_store
from lugos.testing import OfflineAsyncTestCase, memory_conversation_store, sequential_ids

from ..support.keys import one_key, sealing
from ..support.runs import (
    LEASE_MS,
    MovableClock,
    as_object,
    call_turn,
    collect,
    scripted,
    text_turn,
)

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


def _held(value: object) -> str:
    """Return what an inner store holds as text: every field, recursively, by `repr`."""
    if is_dataclass(value) and not isinstance(value, type):
        return repr({f.name: _held(getattr(value, f.name)) for f in fields(value)})
    if isinstance(value, (list, tuple)):
        items: list[object] = [*value]
        return repr([_held(each) for each in items])
    return repr(value)


class EncryptedStoresWithMediaTest(OfflineAsyncTestCase):
    """Encrypted stores with media."""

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
