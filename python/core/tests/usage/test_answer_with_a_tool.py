# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/core/test/usage/answer-with-a-tool.test.ts
"""Answer a question with a tool.

Task: answer a customer's question with an agent that calls one of the application's tools.
Guide: docs/guides/core.md, "A complete program" and "The steps".

The model is a `ModelPort` written here: model call n streams turn n of a script, so the run is
the same on every machine. A real application passes a provider adapter instead.
"""

import asyncio
from collections.abc import AsyncIterator, Sequence
from dataclasses import dataclass

from lugos.core import (
    AbortSignal,
    Agent,
    AgentEvent,
    AssistantMessage,
    Budget,
    Clock,
    Effect,
    FinishPart,
    FinishReason,
    IdGen,
    JsonValue,
    Message,
    ModelRequest,
    ModelStreamPart,
    ReportedUsage,
    RunFinished,
    RunHandle,
    RunResult,
    RunStarted,
    StepStarted,
    StopReason,
    SystemMessage,
    TextDelta,
    TextDeltaPart,
    TextFormat,
    TextPart,
    Tool,
    ToolCall,
    ToolCalled,
    ToolContext,
    ToolError,
    ToolErrorCode,
    ToolMessage,
    ToolResult,
    ToolResultReported,
    ToolSpec,
    Usage,
    UsageReported,
    UserMessage,
    define_agent,
)
from lugos.testing import OfflineAsyncTestCase


class ScriptedModel:
    """A scripted model: model call n streams turn n and keeps the request it received."""

    def __init__(self, id: str, turns: Sequence[Sequence[ModelStreamPart]]) -> None:
        """Keep the script."""
        self.id = id
        self.requests: list[ModelRequest] = []
        self._turns = turns

    async def stream(
        self, request: ModelRequest, signal: AbortSignal
    ) -> AsyncIterator[ModelStreamPart]:
        """Stream the next turn of the script."""
        self.requests.append(request)
        if len(self.requests) > len(self._turns):
            raise RuntimeError(f"no scripted turn for model call {len(self.requests)}")
        for part in self._turns[len(self.requests) - 1]:
            yield part


class FixedClock:
    """Deterministic time, so that events compare equal from one run to the next."""

    def now(self) -> int:
        """Return 2026-01-01T00:00:00Z, in milliseconds."""
        return 1_767_225_600_000


class SequentialIds:
    """Deterministic ids: `<prefix>1`, `<prefix>2`, …"""

    def __init__(self, prefix: str) -> None:
        """Start the count at zero."""
        self._prefix = prefix
        self._count = 0

    def next(self) -> str:
        """Return the next id."""
        self._count += 1
        return f"{self._prefix}{self._count}"


TOOL_CALLS = FinishReason(unified="tool-calls")
STOP = FinishReason(unified="stop")


@dataclass(frozen=True)
class Shop:
    """What the application knows about the caller: from authentication, never from the model."""

    customer_id: str


@dataclass(frozen=True)
class Order:
    """An order of the shop."""

    customer_id: str
    status: str


ORDERS = {
    "A-1001": Order(customer_id="c-42", status="shipped, arriving Thursday"),
    "A-1002": Order(customer_id="c-7", status="preparing"),
}

contexts: list[ToolContext] = []
READ_ONLY: Effect = "read"


def look_up_order(input: JsonValue, ctx: ToolContext) -> "JsonValue | ToolError":
    """Return the status of one of the caller's orders, or a tool error."""
    contexts.append(ctx)
    order_id = str(input["orderId"]) if isinstance(input, dict) and "orderId" in input else ""
    order = ORDERS.get(order_id)
    # Another customer's order is reported exactly like a missing one.
    assert isinstance(ctx.context, Shop)
    if order is None or order.customer_id != ctx.context.customer_id:
        return ToolError(code="tool_failed", message=f"no order {order_id} for this customer")
    return {"orderId": order_id, "status": order.status}


ORDER_STATUS = Tool[JsonValue](
    name="order_status",
    description="Look up the delivery status of one of the customer’s orders by its id.",  # noqa: RUF001
    input_schema={
        "type": "object",
        "properties": {"orderId": {"type": "string"}},
        "required": ["orderId"],
        "additionalProperties": False,
    },
    effect=READ_ONLY,
    execute=look_up_order,
)

INSTRUCTIONS = "Answer questions about orders. Use order_status; never guess a status."


def assistant(turns: Sequence[Sequence[ModelStreamPart]]) -> tuple[Agent, ScriptedModel]:
    """Return the order assistant on a scripted model, and that model."""
    scripted = ScriptedModel("fake:support", turns)
    # Any object with `now()` is a Clock, and any with `next()` an IdGen.
    clock: Clock = FixedClock()
    ids: IdGen = SequentialIds("order-")
    agent = define_agent(
        name="order-assistant",
        instructions=INSTRUCTIONS,
        model=scripted,
        tools=[ORDER_STATUS],
        budget=Budget(max_steps=4, max_input_tokens=20_000, max_output_tokens=1_000),
        clock=clock,
        ids=ids,
    )
    return agent, scripted


REPORTED = ReportedUsage(input_tokens=120, output_tokens=18)


def ask_for_order(order_id: str) -> list[ModelStreamPart]:
    """Return a reply that calls order_status for `order_id`."""
    return [
        ToolCall(call_id="call-1", name="order_status", input=f'{{"orderId":"{order_id}"}}'),
        FinishPart(finish_reason=TOOL_CALLS, usage=REPORTED),
    ]


def answer(*deltas: str) -> list[ModelStreamPart]:
    """Return a text reply streamed in `deltas`."""
    parts: list[ModelStreamPart] = [TextDeltaPart(delta=delta) for delta in deltas]
    usage = ReportedUsage(input_tokens=190, output_tokens=11)
    parts.append(FinishPart(finish_reason=STOP, usage=usage))
    return parts


class AnswerWithAToolTest(OfflineAsyncTestCase):
    """Answer a question with a tool."""

    async def test_streams_the_tool_call_and_sums_the_usage(self) -> None:
        """given an order-status tool and a model that calls it, when the customer asks about an
        order, then the run streams the tool call, its result and the answer, and the result sums
        the usage
        """
        contexts.clear()
        agent, model = assistant(
            [
                ask_for_order("A-1001"),
                answer("Your order A-1001 has shipped ", "and arrives Thursday."),
            ]
        )

        run: RunHandle = agent.run("Where is my order A-1001?", context=Shop(customer_id="c-42"))
        events: list[AgentEvent] = []
        async for event in run:
            events.append(event)
        result: RunResult = await run.result

        call = ToolCall(call_id="call-1", name="order_status", input='{"orderId":"A-1001"}')
        tool_result = ToolResult(
            call_id="call-1",
            name="order_status",
            kind="value",
            output={"orderId": "A-1001", "status": "shipped, arriving Thursday"},
        )
        self.assertEqual(
            events,
            [
                RunStarted(run_id="order-1", agent="order-assistant", model="fake:support"),
                StepStarted(step=1),
                UsageReported(usage=Usage(input_tokens=120, output_tokens=18)),
                ToolCalled(call=call),
                ToolResultReported(result=tool_result),
                StepStarted(step=2),
                TextDelta(message_id="order-3", delta="Your order A-1001 has shipped "),
                TextDelta(message_id="order-3", delta="and arrives Thursday."),
                UsageReported(usage=Usage(input_tokens=190, output_tokens=11)),
                RunFinished(
                    stop_reason="end",
                    output="Your order A-1001 has shipped and arrives Thursday.",
                ),
            ],
        )
        usage = Usage(input_tokens=310, output_tokens=29)
        end: StopReason = "end"
        self.assertEqual(
            result,
            RunResult(
                output="Your order A-1001 has shipped and arrives Thursday.",
                usage=usage,
                stop_reason=end,
            ),
        )

        # The tool received the caller's context, never something the model chose.
        self.assertEqual(len(contexts), 1)
        ctx = contexts[0]
        self.assertEqual(
            (ctx.context, ctx.step, ctx.call_id, ctx.idempotency_key),
            (Shop(customer_id="c-42"), 1, "call-1", "order-1:1:0"),
        )
        self.assertIsInstance(ctx.signal, AbortSignal)

        # The model sees the tool as a ToolSpec, and the conversation as messages: the
        # instructions are the only system message; the question and the tool result travel as
        # user and tool data.
        spec = ToolSpec(
            name=ORDER_STATUS.name,
            description=ORDER_STATUS.description,
            input_schema=ORDER_STATUS.input_schema,
        )
        self.assertEqual(model.requests[0].tools, (spec,))
        self.assertEqual(model.requests[0].tool_choice, "auto")
        self.assertEqual(model.requests[0].response_format, TextFormat())
        system = SystemMessage(content=INSTRUCTIONS)
        question = TextPart(text="Where is my order A-1001?")
        user = UserMessage(content=(question,))
        reply = AssistantMessage(content=(call,))
        results = ToolMessage(content=(tool_result,))
        history: tuple[Message, ...] = (system, user, reply, results)
        self.assertEqual(model.requests[0].messages, (system, user))
        self.assertEqual(model.requests[1].messages, history)

        # What the model received for the tool call is the tool-result part of the next model
        # call's last message, and it equals the output of the tool.result event. Matching a
        # message on its class gives its content type: a tool message's content is ToolResults.
        last = model.requests[1].messages[-1]
        received = last.content[0].output if isinstance(last, ToolMessage) else None
        emitted = [event.result for event in events if isinstance(event, ToolResultReported)]
        self.assertEqual(received, {"orderId": "A-1001", "status": "shipped, arriving Thursday"})
        self.assertEqual(received, emitted[0].output)

    async def test_tool_error_reaches_the_model(self) -> None:
        """given another customer’s order id, when the tool answers with toolError, then the model
        receives an error result with its code and message and the run goes on
        """  # noqa: RUF002 (the reference title's apostrophe, verbatim)
        agent, model = assistant([ask_for_order("A-1002"), answer("I cannot find it.")])

        run = agent.run("Where is my order A-1002?", context=Shop(customer_id="c-42"))
        results: list[ToolResult] = []
        async for event in run:
            if isinstance(event, ToolResultReported):
                results.append(event.result)

        output: JsonValue = {"code": "tool_failed", "message": "no order A-1002 for this customer"}
        error = ToolResult(call_id="call-1", name="order_status", kind="error", output=output)
        self.assertEqual(results, [error])
        self.assertEqual(model.requests[1].messages[-1], ToolMessage(content=(error,)))
        self.assertEqual((await run.result).stop_reason, "end")

    async def test_a_lookalike_is_a_value(self) -> None:
        """given a tool that returns a plain object shaped like an error, when it runs, then the
        object is an ordinary value: only toolError makes an error result
        """
        made = ToolError(code="tool_timeout", message="the carrier did not answer")
        code: ToolErrorCode = made.code
        self.assertIsInstance(made, ToolError)
        self.assertEqual(code, "tool_timeout")
        lookalike: JsonValue = {"code": "tool_timeout", "message": "a field of the order record"}
        self.assertNotIsInstance(lookalike, ToolError)

        record = Tool[object](
            name="record",
            description="Return the raw carrier record.",
            input_schema={"type": "object"},
            effect="read",
            execute=lambda _input, _ctx: lookalike,
        )
        model = ScriptedModel(
            "fake:support",
            [
                [
                    ToolCall(call_id="r", name="record", input="{}"),
                    FinishPart(finish_reason=TOOL_CALLS),
                ],
                answer("Done."),
            ],
        )
        agent = define_agent(
            name="records", model=model, tools=[record], budget=Budget(max_steps=2)
        )
        results: list[ToolResult] = []
        async for event in agent.run("Show the record."):
            if isinstance(event, ToolResultReported):
                results.append(event.result)
        self.assertEqual(
            results, [ToolResult(call_id="r", name="record", kind="value", output=lookalike)]
        )

    async def test_max_parallel_tools(self) -> None:
        """given a reply with three tool calls and maxParallelTools: 2, when the tools run, then at
        most two run at once and the results follow call order, whatever order they finish in
        """
        running = 0
        most = 0
        finish: dict[str, asyncio.Event] = {}
        started: list[str] = []

        def slow(name: str) -> Tool[object]:
            async def execute(_input: object, _ctx: ToolContext) -> str:
                nonlocal running, most
                running += 1
                most = max(most, running)
                started.append(name)
                finish[name] = asyncio.Event()
                await finish[name].wait()
                running -= 1
                return name

            return Tool[object](
                name=name,
                description=f"The {name} lookup.",
                input_schema={"type": "object"},
                effect="read",
                execute=execute,
            )

        model = ScriptedModel(
            "fake:support",
            [
                [
                    ToolCall(call_id="a", name="stock", input="{}"),
                    ToolCall(call_id="b", name="price", input="{}"),
                    ToolCall(call_id="c", name="delivery", input="{}"),
                    FinishPart(finish_reason=TOOL_CALLS),
                ],
                answer("In stock, 12 EUR, tomorrow."),
            ],
        )
        agent = define_agent(
            name="catalogue",
            model=model,
            tools=[slow("stock"), slow("price"), slow("delivery")],
            max_parallel_tools=2,
            budget=Budget(max_steps=2),
        )

        run = agent.run("Tell me everything about item 7.")
        results: list[ToolResult] = []

        async def consume() -> None:
            async for event in run:
                if isinstance(event, ToolResultReported):
                    results.append(event.result)

        consumed = asyncio.ensure_future(consume())
        # A turn of the event loop lets the run start its tools; finish the second tool first.
        while len(started) < 2:
            await asyncio.sleep(0)
        await asyncio.sleep(0)
        self.assertEqual(started, ["stock", "price"])
        finish["price"].set()
        while len(started) < 3:
            await asyncio.sleep(0)
        finish["stock"].set()
        finish["delivery"].set()
        await consumed

        self.assertEqual(most, 2)
        self.assertEqual([result.call_id for result in results], ["a", "b", "c"])
        self.assertEqual((await run.result).stop_reason, "end")

    async def test_four_at_once_by_default(self) -> None:
        """given a reply with five tool calls and no maxParallelTools, when the tools run, then at
        most four run at once, and a tool that returns undefined sends null back
        """
        running = 0
        most = 0
        four_running = asyncio.Event()

        async def execute(_input: object, _ctx: ToolContext) -> None:
            nonlocal running, most
            running += 1
            most = max(most, running)
            if running == 4:
                four_running.set()
            await four_running.wait()
            await asyncio.sleep(0)  # yield, as an await does in the reference, before leaving
            running -= 1
            return None

        notify = Tool[object](
            name="notify",
            description="Notify a warehouse; returns nothing.",
            input_schema={"type": "object"},
            effect="read",
            execute=execute,
        )
        five: list[ModelStreamPart] = [
            ToolCall(call_id=call_id, name="notify", input="{}")
            for call_id in ["1", "2", "3", "4", "5"]
        ]
        model = ScriptedModel(
            "fake:support",
            [[*five, FinishPart(finish_reason=TOOL_CALLS)], answer("All five warehouses know.")],
        )
        agent = define_agent(
            name="dispatch", model=model, tools=[notify], budget=Budget(max_steps=2)
        )

        self.assertEqual((await agent.run("Tell every warehouse.").result).stop_reason, "end")
        self.assertEqual(most, 4)
        self.assertEqual(
            model.requests[1].messages[-1],
            ToolMessage(
                content=tuple(
                    ToolResult(call_id=str(at + 1), name="notify", kind="value", output=None)
                    for at in range(len(five))
                )
            ),
        )
