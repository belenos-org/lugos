# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/core/test/usage/return-structured-output.test.ts
"""Return structured output.

Task: get an object instead of text: give the agent an output schema; every request then asks the
model for JSON, and the final answer is parsed and validated before it becomes `result.output`.
Guide: packages/core/README.md, API surface, `AgentConfig.output`.
"""

from collections.abc import AsyncIterator, Sequence

from lugos.core import (
    UNSET,
    AbortSignal,
    Agent,
    Budget,
    FinishPart,
    FinishReason,
    Invalid,
    Issue,
    JsonFormat,
    JsonSchema,
    JsonValue,
    ModelRequest,
    ModelStreamPart,
    OutputSchema,
    ReportedUsage,
    ResponseFormat,
    SerializableError,
    TextDeltaPart,
    Valid,
    define_agent,
)
from lugos.testing import OfflineAsyncTestCase


class ScriptedModel:
    """A model port whose model calls each play the next scripted turn."""

    def __init__(self, turns: Sequence[Sequence[ModelStreamPart]]) -> None:
        """Keep the turns and record every request."""
        self.id = "test:scripted"
        self.requests: list[ModelRequest] = []
        self._turns = turns

    async def stream(
        self, request: ModelRequest, signal: AbortSignal
    ) -> AsyncIterator[ModelStreamPart]:
        """Yield the parts of the next scripted turn."""
        self.requests.append(request)
        if len(self.requests) > len(self._turns):
            raise RuntimeError(f"no scripted turn for model call {len(self.requests)}")
        for part in self._turns[len(self.requests) - 1]:
            yield part


def say(*deltas: str) -> list[ModelStreamPart]:
    """Return a text reply streamed in the given deltas."""
    parts: list[ModelStreamPart] = [TextDeltaPart(delta=delta) for delta in deltas]
    usage = ReportedUsage(input_tokens=10, output_tokens=5)
    parts.append(FinishPart(finish_reason=FinishReason(unified="stop"), usage=usage))
    return parts


INVOICE_SCHEMA: JsonSchema = {
    "type": "object",
    "properties": {"total": {"type": "number"}, "currency": {"type": "string"}},
    "required": ["total", "currency"],
}


def validate_invoice(value: JsonValue) -> Valid[JsonValue] | Invalid:
    """Check an invoice, as a hand-written validator or a validation library's wrapper does."""
    if isinstance(value, dict):
        total = value.get("total")
        currency = value.get("currency")
        if (
            isinstance(total, (int, float))
            and not isinstance(total, bool)
            and isinstance(currency, str)
        ):
            invoice: JsonValue = {"total": total, "currency": currency}
            return Valid(value=invoice)
    return Invalid(issues=(Issue(message="total must be a number and currency a string"),))


def extractor(turns: Sequence[Sequence[ModelStreamPart]]) -> tuple[Agent, ScriptedModel]:
    """Return an agent that answers with an invoice, and its model."""
    model = ScriptedModel(turns)
    output = OutputSchema(schema=INVOICE_SCHEMA, validate=validate_invoice)
    agent = define_agent(name="invoices", model=model, output=output, budget=Budget(max_steps=2))
    return agent, model


class ReturnStructuredOutputTest(OfflineAsyncTestCase):
    """Return structured output."""

    async def test_valid_json(self) -> None:
        """given an output schema, when the model answers with valid JSON, then every request asks
        for JSON with the schema and result.output is the typed object
        """
        agent, model = extractor([say('{"total": 129.5,', ' "currency": "EUR"}')])

        result = await agent.run("Extract the invoice: total 129.50 EUR.").result

        response_format: ResponseFormat | None = model.requests[0].response_format
        self.assertEqual(response_format, JsonFormat(schema=INVOICE_SCHEMA))
        self.assertEqual(result.stop_reason, "end")
        self.assertEqual(result.output, {"total": 129.5, "currency": "EUR"})

    async def test_invalid_answer(self) -> None:
        """given an answer that is not JSON, or JSON the schema refuses, when the run ends, then
        result.error has code output_invalid and the model is not asked again
        """
        for text, detail in (
            ("The total is 129.50 EUR.", "not valid JSON"),
            (
                '{"total": "129.50", "currency": "EUR"}',
                "total must be a number and currency a string",
            ),
        ):
            with self.subTest(text):
                agent, model = extractor([say(text), say('{"total": 129.5, "currency": "EUR"}')])

                result = await agent.run("Extract the invoice.").result

                self.assertIsNone(result.stop_reason)
                self.assertIs(result.output, UNSET)
                self.assertEqual(
                    result.error,
                    SerializableError(
                        name="LugosError",
                        message=f"the answer is not valid output: {detail}",
                        code="output_invalid",
                    ),
                )
                self.assertEqual(len(model.requests), 1)
