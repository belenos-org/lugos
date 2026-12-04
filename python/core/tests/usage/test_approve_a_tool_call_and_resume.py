# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/core/test/usage/approve-a-tool-call-and-resume.test.ts
"""Approve a tool call and resume.

Task: let a human approve, edit or deny a tool call before it runs. The run stops with
interrupted and hands back a JSON state; the application stores it, asks the human, and resumes
the run later, possibly in another process, with one answer per approval request.
Guide: packages/core/README.md, API surface, `Tool.needsApproval`, `RunOptions.resume`,
`approvals`; the hitl guide (docs/guides/hitl.md) adds stores and an approval desk.
"""

import copy
import json
from collections.abc import AsyncIterator, Sequence
from dataclasses import dataclass

from lugos.core import (
    AbortSignal,
    Agent,
    AgentEvent,
    ApprovalAnswer,
    ApprovalRequest,
    Approvals,
    Approved,
    Budget,
    Decision,
    Denied,
    FinishPart,
    FinishReason,
    Interrupt,
    Interrupted,
    Invalid,
    Issue,
    JsonValue,
    LugosConfigError,
    LugosError,
    Middleware,
    ModelPort,
    ModelRequest,
    ModelStreamPart,
    Proceed,
    ReportedUsage,
    RunFinished,
    RunResult,
    RunStarted,
    SerializedRunState,
    StepContext,
    TextDeltaPart,
    Tool,
    ToolCall,
    ToolContext,
    ToolMessage,
    ToolResult,
    ToolResultReported,
    Valid,
    Validator,
    define_agent,
    run_state_from_json,
    run_state_to_json,
)
from lugos.testing import OfflineAsyncTestCase


class ScriptedModel:
    """A scripted model: model call n streams turn n and keeps the request it received."""

    id = "test:scripted"

    def __init__(self, turns: Sequence[Sequence[ModelStreamPart]]) -> None:
        """Keep the script."""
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


def say(text: str) -> list[ModelStreamPart]:
    """Return a text reply."""
    return [
        TextDeltaPart(delta=text),
        FinishPart(
            finish_reason=FinishReason(unified="stop"),
            usage=ReportedUsage(input_tokens=10, output_tokens=5),
        ),
    ]


@dataclass(frozen=True)
class Transfer:
    """A validated transfer."""

    to: str
    amount: float


def to_transfer(value: JsonValue) -> Transfer | None:
    """Return the transfer `value` describes; the amount is normalised: "2,500" is 2500."""
    if not isinstance(value, dict) or "to" not in value or "amount" not in value:
        return None
    amount = value["amount"]
    if isinstance(amount, str):
        try:
            amount = float(amount.replace(",", ""))
        except ValueError:
            return None
    if isinstance(amount, bool) or not isinstance(amount, (int, float)):
        return None
    return Transfer(to=str(value["to"]), amount=amount)


def check_transfer(value: JsonValue) -> Valid[Transfer] | Invalid:
    """Check a transfer: the validator gives `execute` and `needs_approval` the transfer."""
    valid = to_transfer(value)
    return Valid(value=valid) if valid else Invalid(issues=(Issue(message="not a transfer"),))


validate_transfer: Validator[Transfer] = check_transfer


def large(input: Transfer, _ctx: ToolContext) -> bool:
    """Large transfers need a human; small ones run at once. It sees the validated input."""
    return input.amount >= 1000


sent: list[Transfer] = []


def send_money(input: Transfer, _ctx: ToolContext) -> JsonValue:
    """Record the transfer and confirm it."""
    sent.append(input)
    return {"transferred": input.amount, "to": input.to}


TRANSFER = Tool[Transfer](
    name="transfer",
    description="Transfer money to an account.",
    input_schema={
        "type": "object",
        "properties": {"to": {"type": "string"}, "amount": {"type": "number"}},
        "required": ["to", "amount"],
    },
    validate=validate_transfer,
    effect="external",
    needs_approval=large,
    execute=send_money,
)
BALANCE = Tool[object](
    name="balance",
    description="Read the account balance.",
    input_schema={"type": "object"},
    effect="read",
    execute=lambda _input, _ctx: {"balance": 5000},
)

# The model asks for a balance and a large transfer in one reply, then answers.
TRANSFER_REPLY: list[ModelStreamPart] = [
    ToolCall(call_id="c1", name="balance", input="{}"),
    ToolCall(call_id="c2", name="transfer", input='{"to":"ACME","amount":"2,500"}'),
    FinishPart(
        finish_reason=FinishReason(unified="tool-calls"),
        usage=ReportedUsage(input_tokens=10, output_tokens=5),
    ),
]


def banker(model: ModelPort, process: str = "bank-") -> Agent:
    """Return the banker. `ids` is per process: a resumed run in another process draws other
    ids, but keeps its run id.
    """
    return define_agent(
        name="banker",
        model=model,
        tools=[BALANCE, TRANSFER],
        budget=Budget(max_steps=4),
        ids=SequentialIds(process),
    )


def store(state: SerializedRunState | None) -> str:
    """Return what the application stores: the state, as JSON text."""
    assert state is not None
    return json.dumps(run_state_to_json(state))


def load(stored: str) -> SerializedRunState:
    """Return the state the application stored."""
    return run_state_from_json(json.loads(stored))


async def interrupted_run() -> tuple[list[AgentEvent], RunResult, str]:
    """Run until the interrupt; return the events, the result and the stored state."""
    sent.clear()
    first = ScriptedModel([TRANSFER_REPLY])
    run = banker(first).run("Pay ACME 2500.")
    events: list[AgentEvent] = []
    async for event in run:
        events.append(event)
    result = await run.result
    return events, result, store(result.state)


class ApproveAToolCallAndResumeTest(OfflineAsyncTestCase):
    """Approve a tool call and resume."""

    async def test_the_transfer_waits(self) -> None:
        """given a transfer whose amount needs approval, called with a balance read, when the
        model calls both, then the balance is read, the transfer waits, and the run ends
        interrupted with a JSON state
        """
        events, result, _ = await interrupted_run()

        request = ApprovalRequest(
            request_id="bank-3",
            reason="transfer needs approval",
            call=ToolCall(call_id="c2", name="transfer", input='{"to":"ACME","amount":"2,500"}'),
            effect="external",
        )
        self.assertEqual(sent, [])
        self.assertEqual(
            len([event for event in events if isinstance(event, ToolResultReported)]), 1
        )
        interrupt, finished = events[-2:]
        assert isinstance(interrupt, Interrupted)
        self.assertEqual(interrupt.request, request)
        self.assertEqual(finished, RunFinished(stop_reason="interrupted"))
        self.assertEqual(result.stop_reason, "interrupted")
        state = result.state
        assert state is not None
        self.assertEqual(
            (state.version, state.run_id, state.agent, state.step, state.approvals),
            (1, "bank-1", "banker", 1, (request,)),
        )
        self.assertEqual(
            [(call.call_id, call.name) for call in state.pending_tool_calls], [("c2", "transfer")]
        )
        self.assertEqual(
            state.tool_results,
            (ToolResult(call_id="c1", name="balance", kind="value", output={"balance": 5000}),),
        )
        self.assertEqual(events[-2], Interrupted(request=request, state=state))

    async def test_a_new_instance_resumes(self) -> None:
        """given the stored state and an approved answer, when a new agent instance resumes it,
        then the run keeps its run id, the transfer runs once and the run ends with the answer
        """
        _, _, stored = await interrupted_run()
        state = load(stored)
        second = ScriptedModel([say("Paid ACME 2500.")])
        approved: ApprovalAnswer = Approved()
        approvals: Approvals = {"bank-3": approved}

        run = banker(second, "other-process-").run(resume=state, approvals=approvals)
        events: list[AgentEvent] = []
        async for event in run:
            events.append(event)

        self.assertEqual(
            events[0], RunStarted(run_id="bank-1", agent="banker", model="test:scripted")
        )
        self.assertEqual(sent, [Transfer(to="ACME", amount=2500)])
        self.assertEqual(
            second.requests[0].messages[-1],
            ToolMessage(
                content=(
                    ToolResult(
                        call_id="c1", name="balance", kind="value", output={"balance": 5000}
                    ),
                    ToolResult(
                        call_id="c2",
                        name="transfer",
                        kind="value",
                        output={"transferred": 2500, "to": "ACME"},
                    ),
                )
            ),
        )
        result = await run.result
        self.assertEqual((result.stop_reason, result.output), ("end", "Paid ACME 2500."))

    async def test_an_edited_input(self) -> None:
        """given an approved answer with an edited input, when the run resumes, then the tool runs
        with the edit and the model receives { editedInput, output }
        """
        _, _, stored = await interrupted_run()
        second = ScriptedModel([say("Paid ACME 1000.")])
        edited_input: JsonValue = {"to": "ACME", "amount": 1000}

        await (
            banker(second)
            .run(resume=load(stored), approvals={"bank-3": Approved(input=edited_input)})
            .result
        )

        self.assertEqual(sent, [Transfer(to="ACME", amount=1000)])
        results = second.requests[0].messages[-1]
        assert isinstance(results, ToolMessage)
        edited = results.content[1]
        self.assertEqual(
            (edited.call_id, edited.kind, edited.output),
            (
                "c2",
                "value",
                {"editedInput": edited_input, "output": {"transferred": 1000, "to": "ACME"}},
            ),
        )

    async def test_a_denied_answer(self) -> None:
        """given a denied answer with a reason, when the run resumes, then the transfer does not
        run and the model receives a denied result with that reason
        """
        _, _, stored = await interrupted_run()
        second = ScriptedModel([say("The transfer was refused.")])

        run = banker(second).run(
            resume=load(stored), approvals={"bank-3": Denied(reason="over the monthly limit")}
        )
        results: list[ToolResult] = []
        async for event in run:
            if isinstance(event, ToolResultReported):
                results.append(event.result)

        self.assertEqual(sent, [])
        self.assertEqual(
            results,
            [
                ToolResult(
                    call_id="c2",
                    name="transfer",
                    kind="denied",
                    output={"code": "denied", "message": "over the monthly limit"},
                )
            ],
        )
        self.assertEqual((await run.result).stop_reason, "end")

    async def test_a_resume_mistake_throws(self) -> None:
        """given a resume without an answer to every request, of another state version, or with an
        input, when run is called, then it throws LugosConfigError before anything runs
        """
        _, _, stored = await interrupted_run()
        state = load(stored)
        agent = banker(ScriptedModel([]))

        with self.assertRaises(LugosConfigError):
            agent.run(resume=state, approvals={})
        with self.assertRaises(LugosConfigError):
            agent.run(resume=state, approvals={"bank-3": Denied(action="decline")})
        # A state of another version is refused already when it is read back from its JSON.
        other_version = {**run_state_to_json(state), "version": 2}
        with self.assertRaises(LugosError) as raised:
            agent.run(
                resume=run_state_from_json(json.loads(json.dumps(other_version))),
                approvals={"bank-3": Approved()},
            )
        self.assertEqual(raised.exception.code, "wire_invalid")
        # One built in memory is refused by run itself.
        built = copy.copy(state)
        object.__setattr__(built, "version", 2)
        with self.assertRaises(LugosConfigError):
            agent.run(resume=built, approvals={"bank-3": Approved()})
        with self.assertRaises(LugosConfigError):
            agent.run("Pay again.", resume=state, approvals={"bank-3": Approved()})
        with self.assertRaises(LugosConfigError):
            agent.run(None)
        self.assertEqual(sent, [])

    async def test_a_resume_keeps_the_budget(self) -> None:
        """given a run interrupted after it used its steps and tokens, when it resumes, then the
        limits count what the first part used: a resume cannot bypass the budget
        """
        send = Tool[object](
            name="send",
            description="Send a payment.",
            input_schema={"type": "object"},
            effect="external",
            needs_approval=True,
            execute=lambda _input, _ctx: "sent",
        )

        def spend(output_tokens: int) -> list[ModelStreamPart]:
            return [
                ToolCall(call_id="c1", name="send", input="{}"),
                FinishPart(
                    finish_reason=FinishReason(unified="tool-calls"),
                    usage=ReportedUsage(input_tokens=10, output_tokens=output_tokens),
                ),
            ]

        async def across(
            spent: int, max_steps: int
        ) -> tuple[RunResult, list[ModelRequest], list[int]]:
            budget = Budget(max_steps=max_steps, max_output_tokens=10)
            payer = define_agent(
                name="payer",
                model=ScriptedModel([spend(spent)]),
                tools=[send],
                budget=budget,
                ids=SequentialIds("pay-"),
            )
            first = await payer.run("Pay.").result
            second = ScriptedModel([say("Paid.")])
            seen: list[int] = []

            def before_model(ctx: StepContext) -> Decision:
                seen.append(ctx.usage.output_tokens)
                return Proceed()

            resumed = define_agent(
                name="payer",
                model=second,
                tools=[send],
                middleware=[Middleware(before_model=before_model)],
                budget=budget,
            )
            result = await resumed.run(
                resume=load(store(first.state)), approvals={"pay-3": Approved()}
            ).result
            return result, second.requests, seen

        _, requests, seen = await across(8, 3)
        self.assertEqual([request.max_output_tokens for request in requests], [2])
        self.assertEqual(seen, [8])
        result, requests, _ = await across(10, 3)
        self.assertEqual(result.stop_reason, "budget")
        self.assertEqual(len(requests), 0)
        result, requests, _ = await across(1, 1)
        self.assertEqual(result.stop_reason, "max_steps")
        self.assertEqual(len(requests), 0)

    async def test_a_before_tool_hook_interrupts(self) -> None:
        """given a beforeTool hook that interrupts transfers to a new payee, when the model calls
        the transfer, then the request carries the tool call, its effect and a fresh id, and the
        transfer waits
        """

        def new_payee(_ctx: StepContext, call: ToolCall) -> Decision:
            return Interrupt(reason="ACME is a new payee") if call.name == "transfer" else Proceed()

        sent.clear()
        small: list[ModelStreamPart] = [
            ToolCall(call_id="c1", name="transfer", input='{"to":"ACME","amount":10}'),
            FinishPart(
                finish_reason=FinishReason(unified="tool-calls"),
                usage=ReportedUsage(input_tokens=10, output_tokens=5),
            ),
        ]
        agent = define_agent(
            name="banker",
            model=ScriptedModel([small]),
            tools=[TRANSFER],
            middleware=[Middleware(before_tool=new_payee)],
            budget=Budget(max_steps=2),
            ids=SequentialIds("hook-"),
        )

        result = await agent.run("Pay ACME 10.").result

        self.assertEqual(sent, [])
        assert result.state is not None
        self.assertEqual(
            result.state.approvals,
            (
                ApprovalRequest(
                    request_id="hook-3",
                    reason="ACME is a new payee",
                    call=ToolCall(call_id="c1", name="transfer", input='{"to":"ACME","amount":10}'),
                    effect="external",
                ),
            ),
        )

    async def test_a_before_model_hook_interrupts(self) -> None:
        """given a beforeModel hook that interrupts for a human, when the run resumes approved or
        denied, then the request carries no tool call, approved calls the model and denied ends
        the run with denied without a model call
        """

        def review(_ctx: StepContext) -> Decision:
            return Interrupt(reason="a supervisor must allow this chat")

        def agent(model: ModelPort, middleware: Sequence[Middleware]) -> Agent:
            return define_agent(
                name="supervised",
                model=model,
                middleware=middleware,
                budget=Budget(max_steps=2),
                ids=SequentialIds("sup-"),
            )

        first = await agent(ScriptedModel([]), [Middleware(before_model=review)]).run("Hi").result
        self.assertEqual(first.stop_reason, "interrupted")
        assert first.state is not None
        self.assertEqual(
            first.state.approvals,
            (ApprovalRequest(request_id="sup-2", reason="a supervisor must allow this chat"),),
        )
        # A request from a model-level hook (before_model) carries no tool call: `call` and
        # `effect` are optional, so narrow before reading the tool's name.
        request = first.state.approvals[0]
        subject = "the conversation" if request.call is None else f"tool {request.call.name}"
        self.assertEqual(subject, "the conversation")
        stored = store(first.state)

        allowed = ScriptedModel([say("Hello.")])
        approved = await (
            agent(allowed, []).run(resume=load(stored), approvals={"sup-2": Approved()}).result
        )
        self.assertEqual((approved.stop_reason, approved.output), ("end", "Hello."))

        refused = ScriptedModel([say("never sent")])
        denied = await (
            agent(refused, []).run(resume=load(stored), approvals={"sup-2": Denied()}).result
        )
        self.assertEqual(denied.stop_reason, "denied")
        self.assertEqual(len(refused.requests), 0)
