# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/otel/test/acceptance/evaluation-redact.test.ts
"""FR-FU10 (ADR 0020, section 6): the trace's redact applied to a judge's explanation.

The explanation recorded on the evaluation event is model output, so it is redacted at the place
`"assistant"`.
"""

import json
from dataclasses import dataclass

from lugos.otel import RedactWhere, evaluation_event
from lugos.testing import OfflineTestCase


@dataclass(frozen=True, kw_only=True)
class Record:
    """The fields of a feedback record that the evaluation event reads."""

    name: str
    value: float | None = None
    label: str | None = None
    explanation: str | None = None
    error: str | None = None
    response_id: str | None = None


SCORED = Record(
    name="judge",
    value=1,
    label="correct",
    explanation="The answer repeats the customer address jane@example.com.",
    response_id="resp-1",
)


class EvaluationRedactTest(OfflineTestCase):
    """FR-FU10."""

    def test_redact(self) -> None:
        """FR-FU10: given an evaluation record with an explanation and a redact function, when
        evaluationEvent builds the event with content event, none or absent, then without redact,
        then with event the explanation is redact(explanation, assistant) and redact ran once with
        assistant, with none or absent redact never runs and no explanation is set, and without
        redact the event is identical to today
        """
        calls: list[tuple[str, RedactWhere]] = []

        def redact(text: str, where: RedactWhere) -> str:
            calls.append((text, where))
            return text.replace("jane@example.com", "[email]")

        with_content = evaluation_event(SCORED, content="event", redact=redact)
        self.assertEqual(with_content.name, "gen_ai.evaluation.result")
        self.assertEqual(
            dict(with_content.attributes),
            {
                "gen_ai.evaluation.name": "judge",
                "gen_ai.evaluation.score.value": 1,
                "gen_ai.evaluation.score.label": "correct",
                "gen_ai.evaluation.explanation": "The answer repeats the customer address [email].",
                "gen_ai.response.id": "resp-1",
            },
        )
        self.assertEqual(calls, [(SCORED.explanation, "assistant")])

        calls.clear()
        none = evaluation_event(SCORED, content="none", redact=redact)
        absent = evaluation_event(SCORED, redact=redact)
        self.assertEqual(calls, [])
        self.assertNotIn("gen_ai.evaluation.explanation", none.attributes)
        self.assertEqual(absent, none)

        plain = evaluation_event(SCORED, content="event")
        self.assertEqual(
            dict(plain.attributes),
            {
                **with_content.attributes,
                "gen_ai.evaluation.explanation": SCORED.explanation,
            },
        )
        self.assertEqual(evaluation_event(SCORED), none)
        self.assertEqual(evaluation_event(SCORED, content="none"), none)

    def test_redact_without_text(self) -> None:
        """FR-FU10: given a redact function that returns no text, as an untyped caller may write,
        when evaluationEvent builds the event with content event, then the explanation is not
        recorded as it was given
        """

        def forgetful(_text: str, _where: RedactWhere) -> str:
            # What an untyped caller's function returns: no text at all.
            return json.loads("null")

        event = evaluation_event(SCORED, content="event", redact=forgetful)
        self.assertNotIn("jane@example.com", repr(event))
