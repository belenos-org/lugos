# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/otel/test/acceptance/conventions.test.ts
"""FR-OT1 (ADR 0010, section 5): the spans of a traced run follow the vendored conventions.

The fixture is that of `semantic-conventions-genai` v0.1.0; the spans are those the recording
tracer keeps.
"""

from collections.abc import Mapping

from lugos.core import (
    AgentEvent,
    Conversation,
    JsonValue,
    ReportedUsage,
    RunFinished,
    RunStarted,
    StepStarted,
    ToolCalled,
    ToolResultReported,
    UsageReported,
)
from lugos.otel import GEN_AI_SEMCONV, Prompt, traced_agent
from lugos.testing import OfflineAsyncTestCase, fake_model, fixed_clock

from ..support.conventions import CHAT, EXECUTE_TOOL, INVOKE_AGENT, SOURCE, ConventionSpan
from ..support.models import MemoryConversationStore
from ..support.recording import (
    Call,
    RecordedSpan,
    RecordingTracer,
    agent_over,
    collect,
    reply,
    tool,
)

START = 1_764_662_400_123
STEP = 250
INPUT = "gen_ai.usage.input_tokens"
OUTPUT = "gen_ai.usage.output_tokens"


class ConventionsTest(OfflineAsyncTestCase):
    """FR-OT1 spans follow the pinned conventions."""

    def follows(
        self, span: RecordedSpan, convention: ConventionSpan, values: Mapping[str, JsonValue]
    ) -> None:
        """Assert the fixture's marks on `span`, whose set attributes must equal `values`."""
        self.assertEqual(span.kind, "client" if convention.kind[0] == "CLIENT" else "internal")
        for attribute in convention.attributes:
            expected = values.get(attribute.name) if attribute.lugos == "set" else None
            self.assertEqual(
                span.attributes.get(attribute.name), expected, f"{span.name} {attribute.name}"
            )

    async def test_conventions(self) -> None:
        """FR-OT1: given the vendored fixture of semantic-conventions-genai v0.1.0 and
        tracedAgent(agent, { tracer, clock }) with a model prov:mod, a conversation, a script
        whose step 1 calls a tool and whose step 2 ends with text, when it runs, then the
        exported spans are invoke_agent, two chat mod and one execute_tool with the fixture's
        kinds, the chat and tool spans children of the agent span, each holding the fixture's
        required and set attributes with the run's values and none it omits, the agent span
        lugos.run.id, times equal to the clock's readings as HrTime, GEN_AI_SEMCONV 'v0.1.0', a
        model id without ':' giving both attributes the whole id, and the agent span parented by
        the parent option's span or a root without it
        """
        self.assertEqual(GEN_AI_SEMCONV, "v0.1.0")
        self.assertEqual(SOURCE["tag"], GEN_AI_SEMCONV)

        tracer = RecordingTracer()
        model = fake_model(
            [
                reply(
                    [],
                    [Call(call_id="call-1", name="lookup", input='{"q":"x"}')],
                    ReportedUsage(input_tokens=11, output_tokens=3),
                ),
                reply(["Found ", "it."], [], ReportedUsage(input_tokens=20, output_tokens=7)),
            ],
            id="prov:mod",
        )
        agent = traced_agent(
            agent_over(model, tools=[tool("lookup")]),
            tracer=tracer,
            clock=fixed_clock(START, STEP),
            prompt=Prompt(name="finder", version="3"),
        )
        conversation = Conversation(store=MemoryConversationStore(), id="conv-1")
        events = await collect(agent.run("Find it.", conversation=conversation))

        def at(kind: type[AgentEvent], nth: int = 0) -> int:
            """Return when an event was read, in ns: the traced agent reads its clock per event."""
            index = [i for i, event in enumerate(events) if isinstance(event, kind)][nth]
            return (START + index * STEP) * 1_000_000

        started = events[0]
        assert isinstance(started, RunStarted)

        names = sorted(span.name for span in tracer.spans)
        self.assertEqual(
            names, ["chat mod", "chat mod", "execute_tool lookup", "invoke_agent reader"]
        )
        root = tracer.one("invoke_agent reader")
        chats = tracer.named("chat ")
        tool_span = tracer.one("execute_tool lookup")
        self.assertIsNone(root.parent)
        for child in [*chats, tool_span]:
            self.assertIs(child.parent, root)
            self.assertEqual(child.trace_id, root.trace_id)

        shared = {"gen_ai.agent.name": "reader", "gen_ai.conversation.id": "conv-1"}
        self.follows(root, INVOKE_AGENT, {**shared, "gen_ai.operation.name": "invoke_agent"})
        self.assertEqual(root.attributes["lugos.run.id"], started.run_id)
        self.assertEqual(root.attributes["gen_ai.request.model"], "mod")
        self.assertEqual(root.attributes["gen_ai.usage.input_tokens"], 31)
        self.assertEqual(root.attributes["gen_ai.usage.output_tokens"], 10)
        chat_values: dict[str, JsonValue] = {
            **shared,
            "gen_ai.operation.name": "chat",
            "gen_ai.provider.name": "prov",
            "gen_ai.request.model": "mod",
            "gen_ai.request.stream": True,
            "gen_ai.prompt.name": "finder",
            "gen_ai.prompt.version": "3",
        }
        chat1, chat2 = sorted(chats, key=lambda span: str(span.attributes["lugos.step"]))
        for chat in (chat1, chat2):
            self.follows(chat, CHAT, chat_values)
        self.assertEqual(
            [chat1.attributes[key] for key in ("lugos.step", INPUT, OUTPUT)], [1, 11, 3]
        )
        self.assertEqual(
            [chat2.attributes[key] for key in ("lugos.step", INPUT, OUTPUT)], [2, 20, 7]
        )
        self.assertEqual(chat2.attributes["gen_ai.response.time_to_first_chunk"], STEP / 1000)
        self.follows(
            tool_span,
            EXECUTE_TOOL,
            {
                **shared,
                "gen_ai.operation.name": "execute_tool",
                "gen_ai.tool.name": "lookup",
                "gen_ai.tool.call.id": "call-1",
            },
        )
        self.assertEqual(tool_span.attributes["gen_ai.tool.type"], "function")

        self.assertEqual([root.start, root.end], [at(RunStarted), at(RunFinished)])
        self.assertEqual([chat1.start, chat1.end], [at(StepStarted), at(UsageReported)])
        self.assertEqual([tool_span.start, tool_span.end], [at(ToolCalled), at(ToolResultReported)])
        self.assertEqual([chat2.start, chat2.end], [at(StepStarted, 1), at(UsageReported, 1)])

        # A model id without ':' gives both attributes the whole id.
        local = RecordingTracer()
        plain = traced_agent(agent_over(fake_model([reply(["Hi."])], id="local")), tracer=local)
        await collect(plain.run("Hello"))
        local_chat = local.one("chat local")
        self.assertEqual(local_chat.attributes["gen_ai.provider.name"], "local")
        self.assertEqual(local_chat.attributes["gen_ai.request.model"], "local")

        # The parent option: the agent span is a child of the caller's span.
        nested = RecordingTracer()
        parent_span = nested.start_span(
            "P", parent=None, kind="internal", attributes={}, start_time=0
        )
        child = traced_agent(
            agent_over(fake_model([reply(["Hi."])], id="prov:mod")),
            tracer=nested,
            parent=parent_span,
        )
        await collect(child.run("Hello"))
        parent_span.end(0)
        nested_root = nested.one("invoke_agent reader")
        self.assertIs(nested_root.parent, nested.one("P"))
        self.assertEqual(nested_root.trace_id, nested.one("P").trace_id)
