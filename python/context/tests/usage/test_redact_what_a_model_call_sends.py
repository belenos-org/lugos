# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/context/test/usage/redact-what-a-model-call-sends.test.ts
"""Task: keep personal data out of what a model call sends, with your own redaction function.

The run's transcript keeps the original. Guide: docs/guides/context.md, "The steps" and
"Failure cases".
"""

import re

from lugos.context import Redact, RedactWhere, redact_messages, redaction
from lugos.core import (
    AssistantMessage,
    Budget,
    FinishPart,
    FinishReason,
    Message,
    ModelStreamPart,
    SystemMessage,
    TextDeltaPart,
    TextPart,
    Tool,
    ToolCall,
    ToolContext,
    ToolMessage,
    ToolResult,
    UserMessage,
    define_agent,
    json_text,
    message_to_json,
)
from lugos.testing import OfflineAsyncTestCase, OfflineTestCase, fake_model


# Your detector: lugos ships none. Here, any e-mail address.
def hide_emails(text: str, _where: RedactWhere) -> str:
    """Replace each e-mail address with `[email]`."""
    return re.sub(r"[\w.+-]+@[\w-]+(\.[\w-]+)+", "[email]", text)


redact: Redact = hide_emails


def customer(_input: object, _ctx: ToolContext) -> object:
    """Return the customer record."""
    return {"id": "42", "email": "ada@example.org", "status": "active"}


class RedactWhatAModelCallSendsTest(OfflineAsyncTestCase):
    """Redact what a model call sends."""

    async def test_redaction(self) -> None:
        """given an agent with redaction(redact) as its last middleware and a user message
        holding an e-mail address, when the run makes its model calls, then the model receives
        the address replaced in the user text and in the tool result, and the run result keeps
        the original answer
        """
        ask: list[ModelStreamPart] = [
            ToolCall(call_id="c1", name="customer", input='{"id":"42"}'),
            FinishPart(finish_reason=FinishReason(unified="tool-calls")),
        ]
        answer: list[ModelStreamPart] = [
            TextDeltaPart(delta="Your account is active."),
            FinishPart(finish_reason=FinishReason(unified="stop")),
        ]
        model = fake_model([ask, answer])
        agent = define_agent(
            name="support",
            instructions="Answer account questions.",
            model=model,
            tools=[
                Tool[object](
                    name="customer",
                    description="Reads a customer record.",
                    input_schema={"type": "object"},
                    effect="read",
                    execute=customer,
                )
            ],
            middleware=[redaction(redact)],
            budget=Budget(max_steps=2),
        )

        result = await agent.run("I am ada@example.org, is my account active?").result

        self.assertEqual(result.output, "Your account is active.")
        sent = json_text([message_to_json(message) for message in model.requests[1].messages])
        self.assertNotIn("ada@example.org", sent)
        self.assertIn("I am [email], is my account active?", sent)
        self.assertIn('"email":"[email]"', sent)
        # The system message is your own instructions: it is never redacted.
        self.assertEqual(
            model.requests[1].messages[0], SystemMessage(content="Answer account questions.")
        )


class RedactMessagesTest(OfflineTestCase):
    """redact_messages for your own summarizer."""

    def test_redact_messages(self) -> None:
        """given a transcript for your own summarizer, when redactMessages walks it, then each
        text is redacted with where it comes from, and a tool call's input stays valid JSON
        """
        seen: list[RedactWhere] = []
        transcript: list[Message] = [
            UserMessage(content=(TextPart(text="Mail bob@example.org."),)),
            AssistantMessage(
                content=(
                    TextPart(text="Sending."),
                    ToolCall(call_id="c1", name="send", input='{"to":"bob@example.org"}'),
                )
            ),
            ToolMessage(
                content=(ToolResult(call_id="c1", name="send", kind="value", output="sent"),)
            ),
        ]

        def recording(text: str, where: RedactWhere) -> str:
            seen.append(where)
            return redact(text, where)

        redacted = redact_messages(transcript, recording)

        self.assertEqual(redacted[0], UserMessage(content=(TextPart(text="Mail [email]."),)))
        second = redacted[1]
        assert isinstance(second, AssistantMessage)
        self.assertEqual(
            second.content[1], ToolCall(call_id="c1", name="send", input='{"to":"[email]"}')
        )
        self.assertEqual(seen, ["user", "assistant", "tool.arguments", "tool.result"])
