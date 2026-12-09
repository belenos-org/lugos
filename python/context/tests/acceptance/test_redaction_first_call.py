# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/context/test/acceptance/redaction-first-call.test.ts
"""FR-CTX16 (plan.md, M13; ADR 0016, section 9).

Redaction applies from the first model call of a run, so the request the model receives first
already has its untrusted texts redacted.
"""

from lugos.context import RedactWhere, redaction
from lugos.core import (
    Budget,
    FinishPart,
    FinishReason,
    ModelStreamPart,
    ProviderDataPart,
    SystemMessage,
    TextDeltaPart,
    TextPart,
    Tool,
    ToolCall,
    ToolContext,
    UserMessage,
    define_agent,
    json_text,
)
from lugos.testing import OfflineAsyncTestCase, fake_model

MARK = "K-7731"


def _order(_input: object, _ctx: ToolContext) -> object:
    return {"order": MARK, "items": [MARK, 3]}


class RedactionFirstCallTest(OfflineAsyncTestCase):
    """redaction."""

    async def test_first_call(self) -> None:
        """given redaction(redact) with a redact that replaces a marker, and a run whose
        instructions and user input hold the marker, when the run ends, then the request sent on
        model call 1 keeps the system message unchanged and holds the user text with the marker
        replaced
        """

        def redact(text: str, _where: RedactWhere) -> str:
            return text.replace(MARK, "[id]")

        first: list[ModelStreamPart] = [
            ProviderDataPart(source="test", data={"note": MARK}),
            TextDeltaPart(delta=f"Looking up {MARK}."),
            ToolCall(
                call_id="c1",
                name="lookup",
                input=json_text({MARK: {"id": MARK, "count": 2, "open": True}}),
            ),
            FinishPart(finish_reason=FinishReason(unified="tool-calls")),
        ]
        last: list[ModelStreamPart] = [
            TextDeltaPart(delta="Done."),
            FinishPart(finish_reason=FinishReason(unified="stop")),
        ]
        model = fake_model([first, last])
        agent = define_agent(
            name="support",
            instructions=f"Never repeat {MARK}.",
            model=model,
            tools=[
                Tool[object](
                    name="lookup",
                    description=f"Looks up an order such as {MARK}.",
                    input_schema={"type": "object"},
                    effect="read",
                    execute=_order,
                )
            ],
            middleware=[redaction(redact)],
            budget=Budget(max_steps=2),
        )

        result = await agent.run(f"Where is order {MARK}?").result
        self.assertEqual(result.stop_reason, "end")

        self.assertEqual(
            list(model.requests[0].messages),
            [
                SystemMessage(content=f"Never repeat {MARK}."),
                UserMessage(content=(TextPart(text="Where is order [id]?"),)),
            ],
        )
