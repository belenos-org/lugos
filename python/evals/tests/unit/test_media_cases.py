# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
# It ports packages/evals/test/unit/media-cases.test.ts once the pin moves (ADR 0026 §7).
"""Cases from runs with media (M20, ADR 0025 §5).

`case_from_run` gives a text-only input as the same string as before, and any other its parts.
"""

from collections.abc import Sequence

from lugos.core import (
    AgentEvent,
    AssistantMessage,
    ContentPart,
    ConversationRef,
    FilePart,
    ImagePart,
    RunFinished,
    RunRecord,
    RunStarted,
    SerializedRunState,
    StopEnd,
    SystemMessage,
    TextPart,
    Usage,
    UserMessage,
)
from lugos.evals import Expected, RunCase, case_from_run
from lugos.testing import OfflineTestCase

from ..support.media import PNG_DATA


def record(
    content: Sequence[ContentPart], conversation: ConversationRef | None = None
) -> RunRecord:
    """Return a record of a run ended with `end`, whose user message holds `content`."""
    state = SerializedRunState(
        run_id="run-1",
        agent="billing",
        messages=(
            SystemMessage(content="Answer from the invoices."),
            UserMessage(content=tuple(content)),
            AssistantMessage(content=(TextPart(text="Paid on 3 May."),)),
        ),
        step=1,
        usage=Usage(input_tokens=10, output_tokens=5),
        pending_tool_calls=(),
        tool_results=(),
        approvals=(),
        conversation=conversation,
    )
    return RunRecord(
        run_id="run-1",
        status="ended",
        version=2,
        journal=(),
        end=StopEnd(stop_reason="end", output="Paid on 3 May."),
        state=state,
    )


class MediaCasesTest(OfflineTestCase):
    """Cases from runs with media."""

    def test_cases_from_runs_with_media(self) -> None:
        """FR-MED13: given records with a text-only input and with an input holding an image and a
        PDF, in a user message and as a conversation input, when caseFromRun reads them, then the
        first gives the same string as before M20 and the others their parts
        """
        parts: tuple[ContentPart, ...] = (
            TextPart(text="Is this invoice paid?"),
            ImagePart(media_type="image/png", data=PNG_DATA),
            FilePart(
                media_type="application/pdf",
                filename="report.pdf",
                url="https://files.example.test/report.pdf?sig=abc",
            ),
        )
        text = case_from_run(record=record([TextPart(text="Is it paid?")]))
        self.assertEqual(
            text,
            RunCase(
                id="run-1",
                input="Is it paid?",
                expected=Expected(output="Paid on 3 May.", trajectory=()),
            ),
        )
        self.assertEqual(case_from_run(record=record(parts)).input, parts)
        stored = record([TextPart(text="earlier")], ConversationRef(id="conv-1", input=parts))
        self.assertEqual(case_from_run(record=stored).input, parts)
        events: list[AgentEvent] = [
            RunStarted(run_id="run-2", agent="billing"),
            RunFinished(stop_reason="end", output="Paid."),
        ]
        self.assertEqual(case_from_run(id="case-1", input=parts, events=events).input, parts)
