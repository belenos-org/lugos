# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/core/test/acceptance/structured-output.test.ts
"""Structured output."""

from collections.abc import Sequence

from lugos.core import (
    Budget,
    JsonFormat,
    JsonValue,
    ModelStreamPart,
    OutputSchema,
    RunFailed,
    RunFinished,
    RunHandle,
    define_agent,
)
from lugos.testing import OfflineAsyncTestCase

from ..support.scripted_model import ScriptedModel, SequentialIds, collect, schema, text_turn

ANSWER_SCHEMA: dict[str, JsonValue] = {
    "type": "object",
    "properties": {"answer": {"type": "number"}},
    "required": ["answer"],
}


def is_answer(value: JsonValue) -> JsonValue:
    """Return `{answer}` when the value holds a numeric answer."""
    if isinstance(value, dict):
        answer = value.get("answer")
        if isinstance(answer, (int, float)) and not isinstance(answer, bool):
            return {"answer": answer}
    return None


def answering(turns: Sequence[Sequence[ModelStreamPart]]) -> tuple[ScriptedModel, RunHandle]:
    """Return an agent whose `output` is a JSON Schema plus a validator, and its run."""
    model = ScriptedModel(turns)
    agent = define_agent(
        name="oracle",
        model=model,
        output=OutputSchema(
            schema=ANSWER_SCHEMA, validate=schema(is_answer, "answer must be a number")
        ),
        budget=Budget(max_steps=2),
        ids=SequentialIds(),
    )
    return model, agent.run("What is the answer?")


class StructuredOutputTest(OfflineAsyncTestCase):
    """Structured output."""

    async def test_valid_and_invalid(self) -> None:
        """FR-S1: given an agent with an output schema, when the run ends, then the request
        carries responseFormat: json with the schema. A valid answer gives a typed result.output;
        an invalid one gives run.error with code: 'output_invalid'
        """
        model, run = answering([text_turn(['{"answer":', " 42}"])])
        result = await run.result
        self.assertEqual(model.requests[0].response_format, JsonFormat(schema=ANSWER_SCHEMA))
        self.assertEqual((result.stop_reason, result.output), ("end", {"answer": 42}))

        for text, reason in (
            ("The answer is 42.", "not valid JSON"),
            ('{"answer":"42"}', "answer must be a number"),
        ):
            with self.subTest(text):
                model, run = answering([text_turn([text]), text_turn(['{"answer":42}'])])
                events = await collect(run)
                ends = [e for e in events if isinstance(e, (RunFinished, RunFailed))]
                self.assertEqual(ends, [events[-1]])
                last = events[-1]
                assert isinstance(last, RunFailed)
                self.assertEqual(
                    (last.error.name, last.error.code), ("LugosError", "output_invalid")
                )
                self.assertIn(reason, last.error.message)
                error = (await run.result).error
                self.assertEqual(None if error is None else error.code, "output_invalid")
                self.assertEqual(len(model.requests), 1)
