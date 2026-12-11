# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
# It ports packages/context/test/unit/media-redaction.test.ts once the pin moves (ADR 0026 §7).
"""Redaction of media messages (M20, ADR 0025 §7): text is redacted, media parts are kept."""

from lugos.context import RedactWhere, redact_messages
from lugos.core import FilePart, ImagePart, Message, TextPart, ToolMessage, ToolResult, UserMessage
from lugos.testing import OfflineTestCase

MARK = "K-7731"
PNG_DATA = (
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJ"
    "RU5ErkJggg=="
)
PIXEL = ImagePart(media_type="image/png", data=PNG_DATA)


class RedactionOfMediaMessagesTest(OfflineTestCase):
    """redact_messages over media messages."""

    def test_redaction_of_media_messages(self) -> None:
        """FR-MED12: given messages with text and media parts, a user message with an inline image
        and a PDF by URL and a tool message with tool content holding a text part and an image,
        when redactMessages runs, then each text is redacted, the tool content text as a tool
        result, and each media part equals the input
        """
        pdf = FilePart(
            media_type="application/pdf",
            filename=f"{MARK}.pdf",
            url=f"https://files.example.test/{MARK}.pdf",
        )
        scan = ToolResult(
            call_id="c1",
            name="scan",
            kind="content",
            output={"order": MARK},
            content=(TextPart(text=f"Scan of {MARK}."), PIXEL),
        )
        messages: list[Message] = [
            UserMessage(content=(TextPart(text=f"Read {MARK}."), PIXEL, pdf)),
            ToolMessage(content=(scan,)),
        ]
        where: list[tuple[str, RedactWhere]] = []

        def redact(text: str, at: RedactWhere) -> str:
            where.append((text, at))
            return text.replace(MARK, "[id]")

        redacted_scan = ToolResult(
            call_id="c1",
            name="scan",
            kind="content",
            output={"order": "[id]"},
            content=(TextPart(text="Scan of [id]."), PIXEL),
        )
        self.assertEqual(
            redact_messages(messages, redact),
            [
                UserMessage(content=(TextPart(text="Read [id]."), PIXEL, pdf)),
                ToolMessage(content=(redacted_scan,)),
            ],
        )
        self.assertEqual(
            where,
            [(f"Read {MARK}.", "user"), (MARK, "tool.result"), (f"Scan of {MARK}.", "tool.result")],
        )
