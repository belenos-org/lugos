# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""The code scenarios of the core's event fixtures, ported from `scripts/conformance/scenarios/`.

Hooks, middleware, validators, stores and request hooks are behaviour as code, so each scenario
builds its runs here and records them; the comparison reads only the fixture's expected lines.
"""

import asyncio
from collections.abc import Awaitable, Callable, Sequence
from typing import Literal

from lugos.core import (
    UNSET,
    AbortController,
    ApprovalAnswer,
    Approved,
    AssistantMessage,
    Budget,
    Conversation,
    ConversationExchange,
    Decision,
    Deny,
    Elicitation,
    FinishPart,
    FinishReason,
    Guide,
    Invalid,
    Issue,
    JournalEntry,
    JsonValue,
    LugosError,
    Middleware,
    ModelPort,
    ModelRequest,
    ModelStreamPart,
    OutputSchema,
    PartialUsage,
    PrepareContext,
    PreparedRequest,
    Proceed,
    ReportedUsage,
    RunHandle,
    RunResult,
    Save,
    SaveState,
    StepContext,
    TextDeltaPart,
    TextPart,
    Tool,
    ToolCall,
    ToolContext,
    ToolElicitation,
    UserMessage,
    Valid,
    Validator,
    define_agent,
    event_to_json,
    request_byte_length,
    result_to_json,
)
from lugos.testing import fake_model, fixed_clock, sequential_ids

from .stores import MemoryConversationStore

SCRIPTED = "test:scripted"
Turns = Sequence[Sequence[ModelStreamPart]]


def text_turn(
    deltas: Sequence[str], input_tokens: int = 10, output_tokens: int = 5
) -> list[ModelStreamPart]:
    """Return a text reply streamed in the given deltas, with reported usage."""
    parts: list[ModelStreamPart] = [TextDeltaPart(delta=delta) for delta in deltas]
    usage = ReportedUsage(input_tokens=input_tokens, output_tokens=output_tokens)
    parts.append(FinishPart(finish_reason=FinishReason(unified="stop"), usage=usage))
    return parts


def tool_turn(calls: Sequence[tuple[str, str, str]]) -> list[ModelStreamPart]:
    """Return a reply that requests the given (call id, name, input) tool calls."""
    parts: list[ModelStreamPart] = [
        ToolCall(call_id=call_id, name=name, input=input) for call_id, name, input in calls
    ]
    usage = ReportedUsage(input_tokens=10, output_tokens=5)
    parts.append(FinishPart(finish_reason=FinishReason(unified="tool-calls"), usage=usage))
    return parts


def scripted(turns: Turns, id: str = SCRIPTED) -> ModelPort:
    """Return a model that yields each turn's parts in order."""
    return fake_model(turns, id)


def stub(
    name: str,
    execute: Callable[[object, ToolContext], object],
    effect: str = "read",
    description: str | None = None,
) -> Tool[object]:
    """Return a stub tool with an empty object schema."""
    match effect:
        case "read" | "write" | "external" as kind:
            pass
        case _:
            raise AssertionError(effect)
    return Tool(
        name=name,
        description=description or f"The {name} tool.",
        input_schema={"type": "object"},
        effect=kind,
        execute=execute,
    )


def checked(check: Callable[[JsonValue], JsonValue], message: str) -> Validator[JsonValue]:
    """Return a validator: `check` returns the value, or None to report `message`."""

    def validate(value: JsonValue) -> Valid[JsonValue] | Invalid:
        output = check(value)
        return Invalid(issues=(Issue(message=message),)) if output is None else Valid(value=output)

    return validate


class Recorder:
    """Records the events of a scenario's runs, then its last result or the error it raised."""

    def __init__(self) -> None:
        """Start with nothing recorded."""
        self.lines: list[JsonValue] = []
        self.final: JsonValue = None

    async def record(self, run: RunHandle) -> RunResult:
        """Iterate the run, record its events and its result, and return the result."""
        async for event in run:
            self.lines.append(event_to_json(event))
        result = await run.result
        self.final = {"result": result_to_json(result)}
        return result

    def thrown(self, error: LugosError) -> None:
        """Record the error that ends the scenario."""
        self.final = {
            "thrown": {"name": type(error).__name__, "code": error.code, "message": error.message}
        }

    def output(self) -> list[JsonValue]:
        """Return the recorded lines and the final one."""
        return [*self.lines, self.final]


async def before_tool_hangs(harness: Recorder) -> None:
    """abort-hooks/before-tool-hangs."""
    entered = asyncio.Event()

    async def hang(_ctx: StepContext, _call: ToolCall) -> Decision:
        entered.set()
        await asyncio.get_running_loop().create_future()
        return Proceed()

    controller = AbortController()
    agent = define_agent(
        name="hooked",
        model=scripted([tool_turn([("c1", "lookup", "{}")]), text_turn(["done"])]),
        tools=[stub("lookup", lambda _i, _c: "found", description="Looks something up.")],
        middleware=[Middleware(before_tool=hang)],
        budget=Budget(max_steps=3),
        clock=fixed_clock(0, 1),
        ids=sequential_ids("id-"),
    )
    recorded = asyncio.ensure_future(harness.record(agent.run("go", signal=controller.signal)))
    await entered.wait()
    controller.abort()
    await recorded


async def before_tool_deny_and_guide(harness: Recorder) -> None:
    """middleware/before-tool-deny-and-guide."""

    async def gate(_ctx: StepContext, call: ToolCall) -> Decision:
        if call.name == "send":
            return Deny(reason="sending is off")
        return Guide(feedback="read the cache instead")

    agent = define_agent(
        name="a",
        model=scripted(
            [tool_turn([("c1", "send", "{}"), ("c2", "look", "{}")]), text_turn(["ok"])]
        ),
        tools=[stub(name, lambda _i, _c: "done", "write") for name in ("send", "look")],
        middleware=[Middleware(before_tool=gate)],
        budget=Budget(max_steps=3),
        clock=fixed_clock(0, 1),
        ids=sequential_ids("id-"),
    )
    await harness.record(agent.run("Go"))


async def per_run_and_resume(harness: Recorder) -> None:
    """per-run-model/per-run-and-resume."""
    send = Tool[object](
        name="send",
        description="Sends.",
        input_schema={"type": "object"},
        effect="external",
        needs_approval=True,
        execute=lambda _i, _c: "sent",
    )
    agent = define_agent(
        name="a",
        model=scripted([text_turn(["agent"])], "a:m"),
        tools=[send],
        budget=Budget(max_steps=3),
        clock=fixed_clock(0, 1),
        ids=sequential_ids("id-"),
    )
    await harness.record(agent.run("Hi"))
    paused = await harness.record(
        agent.run("Send.", model=scripted([tool_turn([("c1", "send", "{}")])], "a:m"))
    )
    assert paused.state is not None
    request = paused.state.approvals[0]
    await harness.record(
        agent.run(
            resume=paused.state,
            approvals={request.request_id: Approved()},
            model=scripted([text_turn(["sent"])], "a:m"),
        )
    )


def once(first: Decision) -> Middleware:
    """Return a middleware whose `afterModel` decides `first` on the first reply, then proceeds."""
    consulted = 0

    def after(_ctx: StepContext, _reply: AssistantMessage) -> Decision:
        nonlocal consulted
        consulted += 1
        return first if consulted == 1 else Proceed()

    return Middleware(after_model=after)


async def held_after_guide(harness: Recorder) -> None:
    """held-text/held-after-guide."""

    def reply_calling(words: Sequence[str], call_id: str) -> list[ModelStreamPart]:
        parts: list[ModelStreamPart] = [TextDeltaPart(delta=delta) for delta in words]
        parts.append(ToolCall(call_id=call_id, name="look", input="{}"))
        parts.append(
            FinishPart(
                finish_reason=FinishReason(unified="tool-calls"),
                usage=ReportedUsage(input_tokens=9, output_tokens=3),
            )
        )
        return parts

    agent = define_agent(
        name="holder",
        model=scripted(
            [
                reply_calling(["Guided ", "reply ", "text."], "c1"),
                reply_calling(["Kept ", "reply ", "text."], "c2"),
                text_turn(["Done."]),
            ]
        ),
        tools=[stub("look", lambda _i, _c: "seen", description="Looks.")],
        budget=Budget(max_steps=4),
        stream_text="held",
        middleware=[once(Guide(feedback="Look again."))],
        clock=fixed_clock(0, 1),
        ids=sequential_ids("id-"),
    )
    await harness.record(agent.run("Go."))


def question_of(value: JsonValue) -> str | None:
    """Return the trimmed question of an input."""
    question = value.get("question") if isinstance(value, dict) else None
    return question.strip() if isinstance(question, str) else None


def text_of(value: JsonValue) -> str | None:
    """Return the text of a card input."""
    text = value.get("text") if isinstance(value, dict) else None
    return text if isinstance(text, str) else None


async def interrupted_on_ask(harness: Recorder) -> None:
    """elicitation/interrupted-on-ask."""
    requested: JsonValue = {"type": "object", "properties": {"name": {"type": "string"}}}

    def validate(value: JsonValue) -> Valid[str] | Invalid:
        question = question_of(value)
        if question is None:
            return Invalid(issues=(Issue(message="question must be a string"),))
        return Valid(value=question)

    def execute(_question: str, ctx: ToolContext) -> JsonValue:
        return {"action": "accept", "content": None if ctx.answer is UNSET else ctx.answer}

    assert isinstance(requested, dict)
    ask = Tool[str](
        name="ask",
        description="Asks the user.",
        input_schema={"type": "object", "properties": {"question": {"type": "string"}}},
        validate=validate,
        effect="read",
        elicitation=lambda question: Elicitation(message=question, requested_schema=requested),
        execute=execute,
    )
    agent = define_agent(
        name="asker",
        model=scripted([tool_turn([("c1", "ask", '{"question":"  Whose birthday? "}')])]),
        tools=[ask],
        budget=Budget(max_steps=3),
        clock=fixed_clock(0, 1),
        ids=sequential_ids("id-"),
    )
    await harness.record(agent.run("Plan the party."))


async def double_answer(harness: Recorder) -> None:
    """answer-channel/double-answer."""
    second = asyncio.Event()

    def validate(value: JsonValue) -> Valid[str] | Invalid:
        text = text_of(value)
        if text is None:
            return Invalid(issues=(Issue(message="text must be a string"),))
        return Valid(value=text)

    async def execute(text: str, _ctx: ToolContext) -> JsonValue:
        if text == "first":
            await second.wait()
        if text == "second":
            second.set()
        return {"card": text}

    answer = Tool[str](
        name="answer",
        description="Answers with a card.",
        input_schema={"type": "object", "properties": {"text": {"type": "string"}}},
        validate=validate,
        effect="read",
        execute=execute,
    )
    agent = define_agent(
        name="reader",
        model=scripted(
            [
                tool_turn(
                    [("c1", "answer", '{"text":"first"}'), ("c2", "answer", '{"text":"second"}')]
                )
            ]
        ),
        tools=[answer],
        end_on="answer",
        budget=Budget(max_steps=4),
        clock=fixed_clock(0, 1),
        ids=sequential_ids("id-"),
    )
    await harness.record(agent.run("Twice."))


async def second_run_of_a_conversation(harness: Recorder) -> None:
    """conversation/second-run-of-a-conversation."""
    store = MemoryConversationStore()
    agent = define_agent(
        name="chat",
        instructions="Be brief.",
        model=scripted([text_turn(["O1"]), text_turn(["O2"])]),
        budget=Budget(max_steps=2),
        clock=fixed_clock(0, 1),
        ids=sequential_ids("id-"),
    )
    conversation = Conversation(store=store, id="c1")
    await harness.record(agent.run("Q1", conversation=conversation))
    await harness.record(agent.run("Q2", conversation=conversation))


async def history_counts_toward_max_input_tokens(harness: Recorder) -> None:
    """history-budget/history-counts-toward-max-input-tokens."""
    exchange = ConversationExchange(run_id="r0", input="Remember this.", output="x" * 500)
    messages = (
        UserMessage(content=(TextPart(text="Remember this."),)),
        AssistantMessage(content=(TextPart(text="x" * 500),)),
        UserMessage(content=(TextPart(text="Go"),)),
    )
    with_history = request_byte_length(ModelRequest(messages=messages))
    # The bound itself calls the model; one below ends with budget and no model call.
    for max_input_tokens in (with_history, with_history - 1):
        store = MemoryConversationStore()
        await store.append("c1", exchange)
        agent = define_agent(
            name="a",
            model=scripted([text_turn(["ok"], 10, 1)]),
            budget=Budget(max_steps=1, max_input_tokens=max_input_tokens),
            clock=fixed_clock(0, 1),
            ids=sequential_ids("id-"),
        )
        conversation = Conversation(store=store, id="c1")
        await harness.record(agent.run("Go", conversation=conversation))


async def idempotency_keys(harness: Recorder) -> None:
    """durable-runs/idempotency-keys."""

    def keyed(name: str) -> Tool[object]:
        return stub(name, lambda _i, ctx: f"{name}={ctx.idempotency_key}", "write")

    agent = define_agent(
        name="keeper",
        model=scripted(
            [
                tool_turn([("c1", "a", "{}"), ("c2", "b", "{}")]),
                tool_turn([("c1", "c", "{}")]),
                text_turn(["Done."]),
            ]
        ),
        tools=[keyed(name) for name in ("a", "b", "c")],
        budget=Budget(max_steps=4),
        clock=fixed_clock(0, 1),
        ids=sequential_ids("id-"),
    )
    await harness.record(agent.run("Go."))


async def pipeline_with_guide(harness: Recorder) -> None:
    """prepare-model/pipeline-with-guide."""

    def first(_ctx: PrepareContext, request: PreparedRequest) -> PreparedRequest:
        extra = UserMessage(content=(TextPart(text="A"),))
        return PreparedRequest(messages=(*request.messages, extra), tools=request.tools)

    async def second(_ctx: PrepareContext, request: PreparedRequest) -> PreparedRequest:
        return PreparedRequest(messages=tuple(request.messages), tools=tuple(request.tools))

    guided = False

    def guide(_ctx: StepContext) -> Decision:
        nonlocal guided
        if guided:
            return Proceed()
        guided = True
        return Guide(feedback="Be brief.")

    agent = define_agent(
        name="preparer",
        instructions="Answer.",
        model=scripted([tool_turn([("c1", "look", "{}")]), text_turn(["Done."])]),
        tools=[stub("look", lambda _i, _c: "look done")],
        middleware=[
            Middleware(before_model=guide),
            Middleware(prepare_model=first),
            Middleware(prepare_model=second),
        ],
        budget=Budget(max_steps=2),
        clock=fixed_clock(0, 1),
        ids=sequential_ids("id-"),
    )
    await harness.record(agent.run("Look.", context={"tenant": "t1"}))


class OkPort:
    """A save port that answers `ok` to every save and keeps them, starting from `journal`."""

    def __init__(self, journal: Sequence[JournalEntry] = ()) -> None:
        """Start with no save."""
        self._journal = tuple(journal)
        self.saves: list[Save] = []

    @property
    def journal(self) -> Sequence[JournalEntry]:
        """The journal the run starts with."""
        return self._journal

    async def save(self, save: Save) -> Literal["ok", "lost"]:
        """Keep the save."""
        self.saves.append(save)
        return "ok"


async def begun_external_call(harness: Recorder) -> None:
    """recovery/begun-external-call."""
    port = OkPort()
    first = define_agent(
        name="notifier",
        model=scripted([tool_turn([("c1", "notify", "{}")]), text_turn(["Sent."])]),
        tools=[stub("notify", lambda _i, _c: "notify done", "external")],
        budget=Budget(max_steps=2),
        clock=fixed_clock(0, 1),
        ids=sequential_ids("id-"),
    )
    await harness.record(first.run("Notify.", durable=port))
    reply = next(save for save in port.saves if save.point == "reply")
    assert isinstance(reply, SaveState)
    recovered = OkPort([JournalEntry(key=f"{reply.state.run_id}:1:0")])
    again = define_agent(
        name="notifier",
        model=scripted([]),
        tools=[stub("notify", lambda _i, _c: "notify done", "external")],
        budget=Budget(max_steps=2),
        clock=fixed_clock(0, 1),
        ids=sequential_ids("id-"),
    )
    await harness.record(again.run(resume=reply.state, durable=recovered))


async def ask_and_a_value(harness: Recorder) -> None:
    """returned-ask/ask-and-a-value."""
    date_form = Elicitation(
        message="Which date?",
        requested_schema={"type": "object", "properties": {"date": {"type": "string"}}},
    )
    carry: JsonValue = {"requestState": "opaque-1", "round": 1}

    def book(_input: object, ctx: ToolContext) -> object:
        if ctx.answer is UNSET:
            return ToolElicitation(elicitation=date_form, carry=carry)
        return {"booked": ctx.answer, "carry": None if ctx.carry is UNSET else ctx.carry}

    def echo(_input: object, _ctx: ToolContext) -> object:
        return {
            "elicitation": {
                "message": "Which date?",
                "requestedSchema": {"type": "object", "properties": {"date": {"type": "string"}}},
            },
            "carry": carry,
        }

    agent = define_agent(
        name="asker",
        model=scripted(
            [tool_turn([("c1", "book", "{}"), ("c3", "echo", "{}")]), text_turn(["Booked."])]
        ),
        tools=[stub("book", book, "external"), stub("echo", echo)],
        middleware=[Middleware(after_tool=lambda _ctx, _call, _result: Proceed())],
        budget=Budget(max_steps=3),
        clock=fixed_clock(0, 1),
        ids=sequential_ids("id-"),
    )
    paused = await harness.record(agent.run("Book it."))
    assert paused.state is not None
    approvals: dict[str, ApprovalAnswer] = {
        request.request_id: Approved(content={"date": "2026-12-24"})
        for request in paused.state.approvals
    }
    await harness.record(agent.run(resume=paused.state, approvals=approvals))


async def iterated_twice(harness: Recorder) -> None:
    """run-handle/iterated-twice."""
    run = define_agent(
        name="echo",
        model=scripted([text_turn(["ok"])]),
        budget=Budget(max_steps=1),
        clock=fixed_clock(0, 1),
        ids=sequential_ids("id-"),
    ).run("ping")
    await harness.record(run)
    # The second iteration raises the LugosError run_consumed, which ends the fixture.
    try:
        aiter(run)
    except LugosError as error:
        harness.thrown(error)


async def invalid_answer(harness: Recorder) -> None:
    """structured-output/invalid-answer."""
    answer_schema: JsonValue = {
        "type": "object",
        "properties": {"answer": {"type": "number"}},
        "required": ["answer"],
    }
    assert isinstance(answer_schema, dict)

    def is_answer(value: JsonValue) -> JsonValue:
        answer = value.get("answer") if isinstance(value, dict) else None
        valid = isinstance(answer, (int, float)) and not isinstance(answer, bool)
        return {"answer": answer} if valid else None

    for turn in (text_turn(['{"answer":', " 42}"]), text_turn(['{"answer":"42"}'])):
        agent = define_agent(
            name="oracle",
            model=scripted([turn]),
            output=OutputSchema(
                schema=answer_schema, validate=checked(is_answer, "answer must be a number")
            ),
            budget=Budget(max_steps=2),
            clock=fixed_clock(0, 1),
            ids=sequential_ids("id-"),
        )
        await harness.record(agent.run("What is the answer?"))


async def offered_only_a(harness: Recorder) -> None:
    """tool-not-offered/offered-only-a."""

    def only_a(_ctx: PrepareContext, request: PreparedRequest) -> PreparedRequest:
        tools = tuple(spec for spec in request.tools if spec.name == "a")
        return PreparedRequest(messages=request.messages, tools=tools)

    agent = define_agent(
        name="selective",
        model=scripted(
            [
                tool_turn([("c1", "b", "{}")]),
                tool_turn([("c2", "b", "{}")]),
                text_turn(["Done."]),
            ]
        ),
        tools=[stub(name, lambda _i, _c, name=name: f"{name} done") for name in ("a", "b")],
        middleware=[Middleware(prepare_model=only_a)],
        budget=Budget(max_steps=4),
        clock=fixed_clock(0, 1),
        ids=sequential_ids("id-"),
    )
    await harness.record(agent.run("Go."))


async def reported_twice(harness: Recorder) -> None:
    """tool-usage/reported-twice."""

    def work(_input: object, ctx: ToolContext) -> str:
        assert ctx.report_usage is not None
        ctx.report_usage(PartialUsage(input_tokens=10, output_tokens=5))
        ctx.report_usage(PartialUsage(input_tokens=1, output_tokens=1, cached_input_tokens=2))
        return "worked"

    def probe(_input: object, ctx: ToolContext) -> str:
        assert ctx.report_usage is not None
        ctx.report_usage(PartialUsage(input_tokens=3, output_tokens=2))
        return "probed"

    agent = define_agent(
        name="worker",
        model=scripted(
            [
                tool_turn([("c1", "work", "{}"), ("c2", "probe", "{}")]),
                text_turn(["Done."], 20, 7),
            ]
        ),
        tools=[stub("work", work, description="Works."), stub("probe", probe)],
        budget=Budget(max_steps=3),
        clock=fixed_clock(0, 1),
        ids=sequential_ids("id-"),
    )
    await harness.record(agent.run("Work."))


async def two_requests_in_one_batch(harness: Recorder) -> None:
    """interrupt-order/two-requests-in-one-batch (FR-FU17)."""
    approve = Tool[object](
        name="approve",
        description="The approve tool.",
        input_schema={"type": "object"},
        effect="write",
        needs_approval=True,
        execute=lambda _input, _ctx: "approved",
    )
    agent = define_agent(
        name="a",
        model=scripted(
            [
                tool_turn(
                    [
                        ("c0", "approve", '{"at":0}'),
                        ("c1", "look", '{"at":1}'),
                        ("c2", "approve", '{"at":2}'),
                    ]
                )
            ]
        ),
        tools=[approve, stub("look", lambda _i, _c: "seen", description="Looks.")],
        budget=Budget(max_steps=2),
        clock=fixed_clock(0, 1),
        ids=sequential_ids("id-"),
    )
    await harness.record(agent.run("Go"))


async def two_asks_in_one_batch(harness: Recorder) -> None:
    """interrupt-order/two-asks-in-one-batch (lugos-u48)."""
    form = Elicitation(
        message="Which edition?",
        requested_schema={"type": "object", "properties": {"edition": {"type": "integer"}}},
    )
    agent = define_agent(
        name="a",
        model=scripted(
            [
                tool_turn(
                    [
                        ("c0", "ask", '{"at":0}'),
                        ("c1", "look", '{"at":1}'),
                        ("c2", "ask", '{"at":2}'),
                    ]
                )
            ]
        ),
        tools=[
            stub("ask", lambda _i, _c: ToolElicitation(elicitation=form)),
            stub("look", lambda _i, _c: "seen", description="Looks."),
        ],
        budget=Budget(max_steps=2),
        clock=fixed_clock(0, 1),
        ids=sequential_ids("id-"),
    )
    await harness.record(agent.run("Go"))


class FailingSettlePort(OkPort):
    """A save port whose settle saves fail, as a store that is down."""

    async def save(self, save: Save) -> Literal["ok", "lost"]:
        """Keep the save, then fail it if it is a settle save."""
        self.saves.append(save)
        if save.point == "settle":
            raise RuntimeError("the run store is down")
        return "ok"


async def failed_settle_save(harness: Recorder) -> None:
    """unsaved-usage/failed-settle-save (FR-FU17)."""

    def write(_input: object, ctx: ToolContext) -> str:
        assert ctx.report_usage is not None
        ctx.report_usage(PartialUsage(input_tokens=5, output_tokens=3))
        return "written"

    agent = define_agent(
        name="writer",
        model=scripted([tool_turn([("c1", "write", "{}")]), text_turn(["Done."], 20, 7)]),
        tools=[stub("write", write, "write")],
        budget=Budget(max_steps=3),
        clock=fixed_clock(0, 1),
        ids=sequential_ids("id-"),
    )
    await harness.record(agent.run("Write.", durable=FailingSettlePort()))


CORE_CODE: dict[str, Callable[[Recorder], Awaitable[None]]] = {
    "abort-hooks/before-tool-hangs.jsonl": before_tool_hangs,
    "answer-channel/double-answer.jsonl": double_answer,
    "conversation/second-run-of-a-conversation.jsonl": second_run_of_a_conversation,
    "durable-runs/idempotency-keys.jsonl": idempotency_keys,
    "elicitation/interrupted-on-ask.jsonl": interrupted_on_ask,
    "held-text/held-after-guide.jsonl": held_after_guide,
    "history-budget/history-counts-toward-max-input-tokens.jsonl": (
        history_counts_toward_max_input_tokens
    ),
    "interrupt-order/two-asks-in-one-batch.jsonl": two_asks_in_one_batch,
    "interrupt-order/two-requests-in-one-batch.jsonl": two_requests_in_one_batch,
    "middleware/before-tool-deny-and-guide.jsonl": before_tool_deny_and_guide,
    "per-run-model/per-run-and-resume.jsonl": per_run_and_resume,
    "prepare-model/pipeline-with-guide.jsonl": pipeline_with_guide,
    "recovery/begun-external-call.jsonl": begun_external_call,
    "returned-ask/ask-and-a-value.jsonl": ask_and_a_value,
    "run-handle/iterated-twice.jsonl": iterated_twice,
    "structured-output/invalid-answer.jsonl": invalid_answer,
    "tool-not-offered/offered-only-a.jsonl": offered_only_a,
    "tool-usage/reported-twice.jsonl": reported_twice,
    "unsaved-usage/failed-settle-save.jsonl": failed_settle_save,
}
"""The core's code scenarios, by fixture path under fixtures/events."""
