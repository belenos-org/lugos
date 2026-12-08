# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/context/test/acceptance/redaction.test.ts
"""FR-CTX16 (plan.md, M13; ADR 0016, section 9).

Redaction applies the caller's function to the untrusted texts of the prepared request, string
leaf by string leaf, and to nothing else.
"""

from lugos.context import RedactWhere, redact_messages, redaction
from lugos.core import (
    AssistantMessage,
    Budget,
    Decision,
    FinishPart,
    FinishReason,
    Message,
    Middleware,
    ModelStreamPart,
    Proceed,
    ProviderDataPart,
    StepContext,
    SystemMessage,
    TextDeltaPart,
    TextPart,
    Tool,
    ToolCall,
    ToolContext,
    ToolMessage,
    ToolResult,
    ToolSpec,
    UserMessage,
    define_agent,
    json_text,
    message_to_json,
)
from lugos.testing import OfflineAsyncTestCase, OfflineTestCase, fake_model

MARK = "K-7731"


def _order(_input: object, _ctx: ToolContext) -> object:
    return {"order": MARK, "items": [MARK, 3]}


class RedactionTest(OfflineAsyncTestCase):
    """redaction."""

    async def test_redaction(self) -> None:
        """FR-CTX16: given redaction(redact) with a redact that replaces a marker and records
        where, and a transcript holding the marker in the system message, user text, assistant
        text, a tool call's input (as a string leaf and as an object key), a tool result's output,
        provider data and a tool description, when the request is prepared, then the model
        receives the marker replaced in user text, assistant text, the tool call's string leaf
        (its input still valid JSON) and the tool result; the system message, the object key,
        provider data and the tool spec are unchanged; state.messages still holds the marker;
        redactMessages gives the same messages
        """
        where: list[RedactWhere] = []

        def redact(text: str, at: RedactWhere) -> str:
            if MARK in text:
                where.append(at)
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
        transcripts: list[tuple[Message, ...]] = []

        def record(ctx: StepContext) -> Decision:
            transcripts.append(ctx.messages)
            return Proceed()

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
            middleware=[Middleware(before_model=record), redaction(redact)],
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
        sent = model.requests[1].messages
        self.assertEqual(
            list(sent),
            [
                SystemMessage(content=f"Never repeat {MARK}."),
                UserMessage(content=(TextPart(text="Where is order [id]?"),)),
                AssistantMessage(
                    content=(
                        ProviderDataPart(source="test", data={"note": MARK}),
                        TextPart(text="Looking up [id]."),
                        ToolCall(
                            call_id="c1",
                            name="lookup",
                            input=json_text({MARK: {"id": "[id]", "count": 2, "open": True}}),
                        ),
                    )
                ),
                ToolMessage(
                    content=(
                        ToolResult(
                            call_id="c1",
                            name="lookup",
                            kind="value",
                            output={"order": "[id]", "items": ["[id]", 3]},
                        ),
                    )
                ),
            ],
        )
        self.assertEqual(
            model.requests[1].tools,
            (
                ToolSpec(
                    name="lookup",
                    description=f"Looks up an order such as {MARK}.",
                    input_schema={"type": "object"},
                ),
            ),
        )
        self.assertEqual(
            sorted(set(where)), sorted(["assistant", "tool.arguments", "tool.result", "user"])
        )

        transcript = transcripts[1]
        self.assertIn(f"order {MARK}?", json_text([message_to_json(m) for m in transcript[1:]]))
        self.assertIn(f'"order":"{MARK}"', json_text([message_to_json(m) for m in transcript]))
        self.assertEqual(redact_messages(transcript, redact), list(sent))


class RedactMessagesTest(OfflineTestCase):
    """redactMessages."""

    def test_not_json(self) -> None:
        """given a tool call whose input is not JSON, when redactMessages walks it, then the
        input is redacted as one text
        """
        messages: list[Message] = [
            AssistantMessage(content=(ToolCall(call_id="c1", name="lookup", input=f"{{{MARK}"),))
        ]
        self.assertEqual(
            redact_messages(messages, lambda text, _where: text.replace(MARK, "[id]")),
            [AssistantMessage(content=(ToolCall(call_id="c1", name="lookup", input="{[id]"),))],
        )
