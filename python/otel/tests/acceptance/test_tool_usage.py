# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/otel/test/acceptance/tool-usage.test.ts
"""FR-CTX11 (ADR 0016, section 6): a `usage` event of the tool phase in the agent span's totals.

It adds to no chat span. The reference also maps the run's events with its AG-UI package; the
protocol packages are outside M15 (ADR 0018, Follow-ups), so this port checks the spans and the
`usage` events AG-UI would map.
"""

from lugos.core import PartialUsage, ReportedUsage, ToolContext, UsageReported
from lugos.otel import traced_agent
from lugos.testing import OfflineAsyncTestCase, fake_model

from ..support.recording import Call, RecordingTracer, agent_over, collect, reply, tool

INPUT = "gen_ai.usage.input_tokens"
OUTPUT = "gen_ai.usage.output_tokens"


def _lookup(_input: object, ctx: ToolContext) -> object:
    if ctx.report_usage is not None:
        ctx.report_usage(PartialUsage(input_tokens=100, output_tokens=40))
    return {"ok": True}


class ToolUsageTest(OfflineAsyncTestCase):
    """FR-CTX11 tool usage in traces."""

    async def test_tool_usage(self) -> None:
        """FR-CTX11: given a run whose tool reports usage, traced by tracedAgent and mapped by
        @lugos/ag-ui, when it runs, then the agent span gen_ai.usage.input_tokens and
        output_tokens include the tool usage, no chat span does, and AG-UI emits lugos.usage for
        it
        """
        tracer = RecordingTracer()
        model = fake_model(
            [
                reply(
                    [],
                    [Call(call_id="call-1", name="lookup")],
                    ReportedUsage(input_tokens=11, output_tokens=3),
                ),
                reply(["Found it."], [], ReportedUsage(input_tokens=20, output_tokens=7)),
            ],
            id="prov:mod",
        )
        agent = traced_agent(agent_over(model, tools=[tool("lookup", _lookup)]), tracer=tracer)
        events = await collect(agent.run("Find it."))

        invoke = tracer.one("invoke_agent reader")
        self.assertEqual(invoke.attributes[INPUT], 131)
        self.assertEqual(invoke.attributes[OUTPUT], 50)
        chats = sorted(
            (chat.attributes[INPUT], chat.attributes[OUTPUT]) for chat in tracer.named("chat ")
        )
        self.assertEqual(chats, [(11, 3), (20, 7)])

        usages = [
            (event.usage.input_tokens, event.usage.output_tokens)
            for event in events
            if isinstance(event, UsageReported)
        ]
        self.assertEqual(usages, [(11, 3), (100, 40), (20, 7)])
