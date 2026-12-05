# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/otel/test/usage/redact-recorded-content.test.ts
"""Task: record message content in spans for debugging, keeping secrets out of the backend.

Your own redaction function replaces what must not be recorded; lugos ships no detector.
"""

import json
import re

from lugos.core import (
    Budget,
    FinishPart,
    FinishReason,
    TextDeltaPart,
    Tool,
    ToolCall,
    define_agent,
)
from lugos.otel import RedactWhere, traced_agent
from lugos.testing import OfflineAsyncTestCase, fake_model

from ..support.recording import RecordingTracer


class RedactRecordedContentTest(OfflineAsyncTestCase):
    """Redact recorded content."""

    async def test_redact(self) -> None:
        """given tracedAgent with content 'span' and a redact that hides card numbers, when a
        run whose input, tool arguments, tool result and answer hold a card number is traced,
        then no span holds it, each content attribute holds the replacement, and redact learns
        where each text comes from
        """
        tracer = RecordingTracer()
        seen: list[RedactWhere] = []

        def redact(text: str, where: RedactWhere) -> str:
            # Your detector: lugos ships none. Here, sixteen digits.
            seen.append(where)
            return re.sub(r"\b\d{16}\b", "[card]", text)

        agent = define_agent(
            name="billing",
            model=fake_model(
                [
                    [
                        ToolCall(call_id="c1", name="refund", input='{"card":"4111111111111111"}'),
                        FinishPart(finish_reason=FinishReason(unified="tool-calls")),
                    ],
                    [
                        TextDeltaPart(delta="Refunded to 4111111111111111."),
                        FinishPart(finish_reason=FinishReason(unified="stop")),
                    ],
                ]
            ),
            tools=[
                Tool(
                    name="refund",
                    description="Refunds a card.",
                    input_schema={"type": "object"},
                    effect="read",
                    execute=lambda _input, _ctx: {"card": "4111111111111111", "amount": 20},
                )
            ],
            budget=Budget(max_steps=2),
        )
        traced = traced_agent(agent, tracer=tracer, content="span", redact=redact)

        await traced.run("Refund 4111111111111111, please.").result

        self.assertNotIn("4111111111111111", json.dumps([span.attributes for span in tracer.spans]))
        tool = tracer.one("execute_tool refund").attributes
        self.assertEqual(tool["gen_ai.tool.call.arguments"], {"card": "[card]"})
        self.assertEqual(tool["gen_ai.tool.call.result"], {"card": "[card]", "amount": 20})
        self.assertEqual(
            list(dict.fromkeys(seen)), ["user", "tool.arguments", "tool.result", "assistant"]
        )
