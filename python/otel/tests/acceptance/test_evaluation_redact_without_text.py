# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""FR-FU10 (ADR 0020, section 6): a redact function that returns no text (M16 J-1 correction, N-4).

The reference's new FR-FU10 case of `otel/test/acceptance/evaluation-redact.test.ts`, written
during the pin window; the pin move gives it its place in the ported module.
"""

import json

from lugos.otel import RedactWhere, evaluation_event
from lugos.testing import OfflineTestCase

from .test_evaluation_redact import SCORED


class EvaluationRedactWithoutTextTest(OfflineTestCase):
    """FR-FU10."""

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
