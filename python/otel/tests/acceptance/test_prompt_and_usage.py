# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/otel/test/acceptance/prompt-and-usage.test.ts
"""FR-RES27, FR-RES28 (ADR 0015, otel): the prompt and usage-detail attributes of the chat span.

Checked against the vendored fixtures of `semantic-conventions-genai` v0.1.0.
"""

from collections.abc import Sequence

from lugos.core import ReportedUsage
from lugos.otel import Prompt, traced_agent
from lugos.testing import OfflineAsyncTestCase, fake_model

from ..support.conventions import (
    CACHE_READ,
    CACHE_WRITE,
    CHAT,
    REASONING,
    USAGE_DETAILS_FILE,
)
from ..support.recording import (
    Call,
    RecordedSpan,
    RecordingTracer,
    agent_over,
    collect,
    reply,
    tool,
)

PROMPT_NAME = "gen_ai.prompt.name"
PROMPT_VERSION = "gen_ai.prompt.version"
TWO_CALLS = (
    ReportedUsage(input_tokens=11, output_tokens=3),
    ReportedUsage(input_tokens=20, output_tokens=7),
)


async def traced_run(
    prompt: Prompt | None = None, usages: Sequence[ReportedUsage] = TWO_CALLS
) -> tuple[list[RecordedSpan], RecordedSpan, RecordedSpan]:
    """Trace a run with two model calls and a tool call; return its chats, agent and tool spans."""
    tracer = RecordingTracer()
    first, second = usages
    model = fake_model(
        [
            reply([], [Call(call_id="call-1", name="lookup")], first),
            reply(["Found it."], [], second),
        ],
        id="prov:mod",
    )
    agent = traced_agent(agent_over(model, tools=[tool("lookup")]), tracer=tracer, prompt=prompt)
    await collect(agent.run("Find it."))
    chats = tracer.named("chat ")
    return chats, tracer.one("invoke_agent reader"), tracer.one("execute_tool lookup")


class PromptAttributesTest(OfflineAsyncTestCase):
    """FR-RES27 prompt attributes."""

    async def test_prompt(self) -> None:
        """FR-RES27: given tracedAgent with prompt { name: 'triage', version: '7' }, then without
        it, on a run with two model calls and a tool call, when the run is traced, then each chat
        span carries gen_ai.prompt.name triage and gen_ai.prompt.version 7, the agent and tool
        spans carry neither, without the option no span does, and the conventions fixture marks
        rows 82 and 83 of client-inference.md set
        """
        marks = [
            (row.name, row.line, row.lugos)
            for row in CHAT.attributes
            if row.name in (PROMPT_NAME, PROMPT_VERSION)
        ]
        self.assertEqual(marks, [(PROMPT_NAME, 82, "set"), (PROMPT_VERSION, 83, "set")])

        chats, agent, tool_span = await traced_run(Prompt(name="triage", version="7"))
        self.assertEqual(len(chats), 2)
        for chat in chats:
            self.assertEqual(chat.attributes[PROMPT_NAME], "triage")
            self.assertEqual(chat.attributes[PROMPT_VERSION], "7")
        for span in (agent, tool_span):
            self.assertNotIn(PROMPT_NAME, span.attributes)
            self.assertNotIn(PROMPT_VERSION, span.attributes)

        chats, agent, tool_span = await traced_run()
        for span in (*chats, agent, tool_span):
            self.assertNotIn(PROMPT_NAME, span.attributes)
            self.assertNotIn(PROMPT_VERSION, span.attributes)


class UsageDetailsTest(OfflineAsyncTestCase):
    """FR-RES28 usage-detail attributes."""

    async def test_details(self) -> None:
        """FR-RES28: given a run whose first model call reports cachedInputTokens 30,
        cacheWriteInputTokens 0 and reasoningTokens 7 and whose second reports none, when it is
        traced, then the first chat span carries gen_ai.usage.cache_read.input_tokens 30 and
        gen_ai.usage.reasoning.output_tokens 7 and no cache_write (zero), the second none of the
        three, the input and output token counts are unchanged, and the agent span carries only
        those two usage attributes, the names coming from the v0.1.0 fixture
        """
        self.assertEqual([CACHE_READ[1], CACHE_WRITE[1], REASONING[1]], [106, 107, 113])
        self.assertEqual(USAGE_DETAILS_FILE, "docs/gen-ai/client-inference.md")

        chats, agent, _ = await traced_run(
            None,
            [
                ReportedUsage(
                    input_tokens=40,
                    output_tokens=12,
                    cached_input_tokens=30,
                    cache_write_input_tokens=0,
                    reasoning_tokens=7,
                ),
                ReportedUsage(input_tokens=20, output_tokens=5),
            ],
        )
        first, second = chats
        self.assertEqual(first.attributes[CACHE_READ[0]], 30)
        self.assertEqual(first.attributes[REASONING[0]], 7)
        self.assertNotIn(CACHE_WRITE[0], first.attributes)
        for detail in (CACHE_READ, CACHE_WRITE, REASONING):
            self.assertNotIn(detail[0], second.attributes)
        tokens = ("gen_ai.usage.input_tokens", "gen_ai.usage.output_tokens")
        self.assertEqual([first.attributes[key] for key in tokens], [40, 12])
        self.assertEqual([second.attributes[key] for key in tokens], [20, 5])

        usage_keys = sorted(key for key in agent.attributes if key.startswith("gen_ai.usage."))
        self.assertEqual(usage_keys, list(tokens))
        self.assertEqual([agent.attributes[key] for key in tokens], [60, 17])
