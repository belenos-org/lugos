# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/otel/test/acceptance/redact.test.ts
"""FR-CTX17 (ADR 0016, section 9): the caller's `redact` at the four content sites.

With `content="span"` it is applied where content is recorded; with `content="none"` it is never
called.
"""

import json
from typing import Literal

from lugos.core import ToolContext
from lugos.otel import Redact, RedactWhere, traced_agent
from lugos.testing import OfflineAsyncTestCase, fake_model

from ..support.recording import Call, RecordingTracer, agent_over, reply, tool

MARK = "K-7731"
CONTENT = (
    "gen_ai.input.messages",
    "gen_ai.output.messages",
    "gen_ai.tool.call.arguments",
    "gen_ai.tool.call.result",
)


def _lookup(_input: object, _ctx: ToolContext) -> object:
    return {"order": MARK, "shipped": True}


async def traced(content: Literal["none", "span"], redact: Redact | None = None) -> RecordingTracer:
    """Trace a run whose input, tool call, tool result and output hold the marker."""
    tracer = RecordingTracer()
    model = fake_model(
        [
            reply([], [Call(call_id="c1", name="lookup", input=json.dumps({MARK: [MARK, 2]}))]),
            reply([f"Order {MARK} has shipped."]),
        ]
    )
    agent = traced_agent(
        agent_over(model, tools=[tool("lookup", _lookup)]),
        tracer=tracer,
        content=content,
        redact=redact,
    )
    result = await agent.run(f"Where is {MARK}?").result
    assert result.stop_reason == "end"
    return tracer


def messages(role: str, text: str) -> list[object]:
    """Return the conventions' message list of one text part."""
    return [{"role": role, "parts": [{"type": "text", "content": text}]}]


class RedactTest(OfflineAsyncTestCase):
    """Redact in traces."""

    async def test_redact(self) -> None:
        """FR-CTX17: given tracedAgent with content 'span' and redact, then content 'none' and
        redact, then content 'span' with no redact, when a run whose input, tool call, tool
        result and output hold a marker is traced, then with redact the four content attributes
        hold the marker replaced and redact received 'user', 'tool.arguments', 'tool.result' and
        'assistant'; with content 'none' redact is never called and no content attribute is set;
        with no redact the attributes are as before
        """
        where: list[RedactWhere] = []

        def redact(text: str, at: RedactWhere) -> str:
            where.append(at)
            return text.replace(MARK, "[id]")

        redacted = await traced("span", redact)
        run = redacted.one("invoke_agent reader").attributes
        call = redacted.one("execute_tool lookup").attributes
        self.assertEqual(run["gen_ai.input.messages"], messages("user", "Where is [id]?"))
        self.assertEqual(
            run["gen_ai.output.messages"], messages("assistant", "Order [id] has shipped.")
        )
        # Leaf by leaf: the object key is kept, numbers too.
        self.assertEqual(call["gen_ai.tool.call.arguments"], {MARK: ["[id]", 2]})
        self.assertEqual(call["gen_ai.tool.call.result"], {"order": "[id]", "shipped": True})
        self.assertEqual(sorted(set(where)), ["assistant", "tool.arguments", "tool.result", "user"])

        where.clear()
        quiet = await traced("none", redact)
        self.assertEqual(where, [])
        for span in quiet.spans:
            for key in CONTENT:
                self.assertNotIn(key, span.attributes)

        raw = await traced("span")
        run = raw.one("invoke_agent reader").attributes
        call = raw.one("execute_tool lookup").attributes
        self.assertEqual(run["gen_ai.input.messages"], messages("user", f"Where is {MARK}?"))
        self.assertEqual(
            run["gen_ai.output.messages"], messages("assistant", f"Order {MARK} has shipped.")
        )
        self.assertEqual(call["gen_ai.tool.call.arguments"], {MARK: [MARK, 2]})
        self.assertEqual(call["gen_ai.tool.call.result"], {"order": MARK, "shipped": True})
