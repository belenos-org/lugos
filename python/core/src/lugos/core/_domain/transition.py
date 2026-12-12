# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""The pure agent loop: every decision on run state and event order is taken here.

`transition(state, input)` takes a fact (a `LoopInput`) and returns the next state with the
commands the shell carries out. Ids and times arrive in the inputs as values; nothing here reads a
clock, draws a random number or performs I/O.
"""

import json
import math
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field, replace
from typing import ClassVar, Literal, TypeAlias

from .budget import MEDIA_TOKENS, Budget, output_allowance
from .content import TextPart, input_parts
from .decision import (
    ApprovalRequest,
    Approvals,
    Approved,
    Decision,
    Denied,
    Deny,
    Guide,
    HookName,
    Interrupt,
    OutcomeUnknown,
    Proceed,
)
from .errors import LugosConfigError
from .events import (
    AgentEvent,
    DecisionMade,
    Interrupted,
    RunFailed,
    RunFinished,
    RunStarted,
    StepStarted,
    StopReason,
    TextDelta,
    ToolCalled,
    ToolResultReported,
    UsageReported,
)
from .json import UNSET, Absent, JsonValue, is_json_value, write
from .messages import (
    AssistantMessage,
    Message,
    ProviderDataPart,
    SystemMessage,
    ToolMessage,
    UserMessage,
)
from .model_call import (
    ErrorPart,
    FinishPart,
    FinishReason,
    ModelRequest,
    ModelStreamPart,
    PreparedRequest,
    ResponseFormat,
    TextDeltaPart,
    TextFormat,
    ToolChoice,
    ToolSpec,
    exact_json_text,
    json_text,
    message_length,
    request_byte_length,
    request_bytes,
)
from .outcomes import (
    ApprovalNeeded,
    Attached,
    Coded,
    ErrorEnd,
    InvalidInput,
    JournaledOutcome,
    JournalEntry,
    Returned,
    Save,
    SaveEnd,
    SaveEntry,
    SaveState,
    StopEnd,
    Threw,
    ToolOutcome,
    UnknownOutcome,
)
from .run_state import CheckpointPoint, ConversationExchange, ConversationRef, SerializedRunState
from .serializable_error import SerializableError, to_serializable_error
from .tool_call import Effect, ToolCall, ToolErrorCode, ToolResult
from .usage import ZERO_USAGE, PartialUsage, ReportedUsage, Usage, add_usage

StreamText: TypeAlias = Literal["live", "held", "none"]
"""`live` emits text as it arrives, `held` once `afterModel` proceeds, `none` never."""


@dataclass(frozen=True, slots=True, kw_only=True)
class Recovering:
    """Continues a run from its checkpoint at `point`; `message_id` is for a kept reply's text."""

    point: CheckpointPoint
    message_id: str


@dataclass(frozen=True, slots=True, kw_only=True)
class Start:
    """Starts a run; with `approvals`, resumes a restored state; with `recovering`, recovers it."""

    run_id: str
    at: int
    model: str
    aborted: bool = False
    approvals: Approvals | None = None
    recovering: Recovering | None = None


@dataclass(frozen=True, slots=True, kw_only=True)
class ModelPart:
    """A part of the model call's stream arrived."""

    message_id: str
    part: ModelStreamPart


@dataclass(frozen=True, slots=True, kw_only=True)
class ModelEnded:
    """The model call's stream ended."""


@dataclass(frozen=True, slots=True, kw_only=True)
class Failed:
    """A model call, a hook or the output validator failed.

    `request_sent` is False when a model call's request never left.
    """

    error: SerializableError
    request_sent: bool | None = None


@dataclass(frozen=True, slots=True, kw_only=True)
class OutputChecked:
    """The output validator's answer, valid when it has no issue, with the parsed JSON it got."""

    value: JsonValue
    parsed: JsonValue
    issues: tuple[str, ...] = ()


@dataclass(frozen=True, slots=True, kw_only=True)
class ModelAborted:
    """The run's signal fired during a model call."""


@dataclass(frozen=True, slots=True, kw_only=True)
class Aborted:
    """The run's signal fired outside a model call."""


@dataclass(frozen=True, slots=True, kw_only=True)
class RunnableToolCall:
    """A tool call the shell must validate and execute; `index` is its place in the batch.

    Unless it is `approved`, the shell first asks the tool whether it needs approval or an answer.
    `answer` is an approved elicitation's content, with its `carry`; `key` is the idempotency key,
    `run_id:step:index`; `attempt` is the approval of an unknown outcome that allows this attempt;
    `begun` is set once its begin is saved; `unknown` means the call may have run, so the shell
    answers `UnknownOutcome` without validating or executing it.
    """

    index: int
    key: str
    call_id: str
    name: str
    input: JsonValue
    approved: bool = False
    answer: JsonValue | Absent = UNSET
    carry: JsonValue | Absent = UNSET
    attempt: str | None = None
    begun: JournalEntry | None = None
    unknown: bool = False


@dataclass(frozen=True, slots=True, kw_only=True)
class ToolSettled:
    """The shell's run of a tool call ended; `begun` is the journal entry saved before it ran."""

    index: int
    outcome: ToolOutcome
    begun: JournalEntry | None = None


@dataclass(frozen=True, slots=True, kw_only=True)
class ToolChecked:
    """A `write` or `external` tool call passed its checks: it executes once its begin is saved."""

    call: RunnableToolCall


@dataclass(frozen=True, slots=True, kw_only=True)
class ConsultBeforeModel:
    """Runs `beforeModel` for step `step`."""

    hook: ClassVar[HookName] = "beforeModel"
    step: int


@dataclass(frozen=True, slots=True, kw_only=True)
class ConsultAfterModel:
    """Runs `afterModel` on the reply of step `step`."""

    hook: ClassVar[HookName] = "afterModel"
    step: int
    reply: AssistantMessage


@dataclass(frozen=True, slots=True, kw_only=True)
class ConsultBeforeTool:
    """Runs `beforeTool` on the tool call at `index` of the batch."""

    hook: ClassVar[HookName] = "beforeTool"
    step: int
    index: int
    call: ToolCall


@dataclass(frozen=True, slots=True, kw_only=True)
class ConsultAfterTool:
    """Runs `afterTool` on a tool call's result; `end` is the end tool's value, kept on proceed."""

    hook: ClassVar[HookName] = "afterTool"
    step: int
    index: int
    call: ToolCall
    result: ToolResult
    end: JsonValue | Absent = UNSET


Consult: TypeAlias = ConsultBeforeModel | ConsultAfterModel | ConsultBeforeTool | ConsultAfterTool
"""A request to run one hook through the middleware chain, for the step it belongs to."""


@dataclass(frozen=True, slots=True, kw_only=True)
class Decided:
    """A hook decided; an interrupt carries its request id and, for `beforeTool`, the effect."""

    consult: Consult
    decision: Decision
    request_id: str = ""
    effect: Effect | None = None


@dataclass(frozen=True, slots=True, kw_only=True)
class Loaded:
    """The conversation store loaded these exchanges."""

    exchanges: tuple[ConversationExchange, ...]


@dataclass(frozen=True, slots=True, kw_only=True)
class Prepared:
    """The `prepareModel` pipeline returned this request."""

    request: PreparedRequest


@dataclass(frozen=True, slots=True, kw_only=True)
class Appended:
    """The conversation store appended the run's exchange."""

    output: JsonValue
    parsed: JsonValue


@dataclass(frozen=True, slots=True, kw_only=True)
class Saved:
    """The save in flight was applied."""


@dataclass(frozen=True, slots=True, kw_only=True)
class LeaseLost:
    """Another execution holds the run: a save was fenced out."""


@dataclass(frozen=True, slots=True, kw_only=True)
class StoreFailed:
    """The run store failed a save."""

    message: str


LoopInput: TypeAlias = (
    Start
    | ModelPart
    | ModelEnded
    | Failed
    | OutputChecked
    | ModelAborted
    | Aborted
    | ToolSettled
    | ToolChecked
    | Decided
    | Loaded
    | Prepared
    | Appended
    | Saved
    | LeaseLost
    | StoreFailed
)
"""A fact fed to `transition`: something that happened."""


@dataclass(frozen=True, slots=True, kw_only=True)
class Emit:
    """Emit `event`."""

    event: AgentEvent


@dataclass(frozen=True, slots=True, kw_only=True)
class Persist:
    """Execute a save point; no command follows until it is applied (`Saved`)."""

    save: Save


@dataclass(frozen=True, slots=True, kw_only=True)
class CallModel:
    """Call the model with `request`."""

    request: ModelRequest


@dataclass(frozen=True, slots=True, kw_only=True)
class PrepareModel:
    """Run the `prepareModel` pipeline on the planned request of step `step`."""

    step: int
    request: PreparedRequest


@dataclass(frozen=True, slots=True, kw_only=True)
class RunTools:
    """Validate and execute these tool calls of step `step`."""

    step: int
    calls: tuple[RunnableToolCall, ...]


@dataclass(frozen=True, slots=True, kw_only=True)
class CheckOutput:
    """Validate the parsed final answer."""

    value: JsonValue


@dataclass(frozen=True, slots=True, kw_only=True)
class LoadConversation:
    """Load the conversation `id`'s history."""

    id: str


@dataclass(frozen=True, slots=True, kw_only=True)
class AppendConversation:
    """Append the run's exchange: the commit point, after which only the store's answer decides."""

    id: str
    exchange: ConversationExchange
    output: JsonValue


Command: TypeAlias = (
    Emit
    | Persist
    | CallModel
    | PrepareModel
    | RunTools
    | CheckOutput
    | LoadConversation
    | AppendConversation
    | Consult
)
"""A request from `transition` to the shell."""


@dataclass(frozen=True, slots=True, kw_only=True)
class Reply:
    """The model reply being streamed in the current step; `finish_reason` comes with `finish`.

    `message_id` is kept so that held text is emitted with it; provider data come first in the
    assistant message, in arrival order (ADR 0012).
    """

    message_id: str | None = None
    provider_data: tuple[ProviderDataPart, ...] = ()
    text: str = ""
    tool_calls: tuple[ToolCall, ...] = ()
    usage: ReportedUsage | None = None
    finish_reason: FinishReason | None = None


EMPTY_REPLY = Reply()


@dataclass(frozen=True, slots=True, kw_only=True)
class EndValue:
    """The end tool's last kept value in the batch, with its batch index (reply order wins)."""

    value: JsonValue
    index: int


@dataclass(frozen=True, slots=True, kw_only=True)
class Setup:
    """What the agent gives a run's state: its budget, tools, hooks and answer modes."""

    budget: Budget
    tools: tuple[ToolSpec, ...]
    hooks: tuple[HookName, ...] = ()
    prepares: bool = False
    format: ResponseFormat = field(default_factory=TextFormat)
    tool_choice: ToolChoice = "auto"
    end_on: str | None = None
    stream_text: StreamText = "live"


@dataclass(frozen=True, slots=True, kw_only=True)
class RunState:
    """The state of the pure loop: plain data, so that a run can be serialized.

    `deciding` waits for a model hook, or for the `beforeTool` decisions of a batch.
    `message_bytes` is the sum of the `message_length` of `messages`, kept so that a step's work
    stays constant. `worst_case` is the usage charged for the current model call when the provider
    reports none. `offered` holds the tool names the step's prepared request offered (every tool
    when None; not serialized). `results` holds None until its tool call settles; `emitted` counts
    the leading results emitted as `tool.result`; `cleared` the batch indexes `beforeTool` cleared;
    `edits` the inputs approvers edited, by call id; `after` the commands held until the save in
    flight is applied; `journal` the journal a durable run started with.
    """

    status: Literal["ready", "deciding", "model", "tools", "finished"] = "ready"
    run_id: str = ""
    agent: str
    started_at: int = 0
    messages: tuple[Message, ...]
    message_bytes: int
    step: int = 0
    usage: Usage = ZERO_USAGE
    reply: Reply = EMPTY_REPLY
    worst_case: Usage = ZERO_USAGE
    setup: Setup
    offered: tuple[str, ...] | None = None
    end_output: EndValue | None = None
    conversation: ConversationRef | None = None
    batch: tuple[ToolCall, ...] = ()
    results: tuple[ToolResult | None, ...] = ()
    emitted: int = 0
    cleared: tuple[int, ...] = ()
    requests: tuple[ApprovalRequest, ...] = ()
    edits: Mapping[str, JsonValue] = field(default_factory=dict[str, JsonValue])
    after: tuple[Command, ...] = ()
    journal: tuple[JournalEntry, ...] = ()


@dataclass(frozen=True, slots=True)
class Transition:
    """The next state, and the commands the shell carries out, in order."""

    state: RunState
    commands: tuple[Command, ...]


def initial_run_state(agent: str, messages: Sequence[Message], setup: Setup) -> RunState:
    """Return the state before `Start`: the agent's name, the run's first messages, its setup."""
    return RunState(
        agent=agent,
        messages=tuple(messages),
        message_bytes=sum(message_length(each, _media_tokens(setup)) for each in messages),
        setup=setup,
    )


def serialize_run_state(
    state: RunState, point: CheckpointPoint | None = None
) -> SerializedRunState:
    """Return the state a run resumes from: its projection without the agent's setup.

    `point` marks a checkpoint's save point; an interrupt state has none.
    """
    return SerializedRunState(
        run_id=state.run_id,
        agent=state.agent,
        messages=state.messages,
        step=state.step,
        usage=state.usage,
        pending_tool_calls=tuple(r.call for r in state.requests if r.call is not None),
        tool_results=tuple(result for result in state.results if result is not None),
        approvals=state.requests,
        end_output=UNSET if state.end_output is None else state.end_output.value,
        conversation=state.conversation,
        saved=point,
    )


def restore_run_state(agent: str, saved: SerializedRunState, setup: Setup) -> RunState:
    """Restore a serialized state under the agent's setup.

    A pending batch is the tool calls of the last assistant message; the results before the first
    unsettled one were already emitted.
    """
    last = saved.messages[-1] if saved.messages else None
    batch: tuple[ToolCall, ...] = ()
    if saved.pending_tool_calls and isinstance(last, AssistantMessage):
        batch = tuple(part for part in last.content if isinstance(part, ToolCall))
    found = {result.call_id: result for result in reversed(saved.tool_results)}
    results = tuple(found.get(call.call_id) for call in batch)
    emitted = results.index(None) if None in results else len(results)
    end_output = None
    if saved.end_output is not UNSET:
        # The recorded end value came from the last end tool call that settled with that value: a
        # later one with another value was guided. A resume settles no edited call before it.
        value = json_text(saved.end_output)
        index = max(
            (
                at
                for at, call in enumerate(batch)
                if call.name == setup.end_on and _output(results[at]) == value
            ),
            default=-1,
        )
        end_output = EndValue(value=saved.end_output, index=index)
    return replace(
        initial_run_state(agent, saved.messages, setup),
        run_id=saved.run_id,
        step=saved.step,
        usage=saved.usage,
        batch=batch,
        results=results,
        emitted=emitted,
        requests=saved.approvals,
        end_output=end_output,
        conversation=saved.conversation,
    )


def _output(result: ToolResult | None) -> str | None:
    return None if result is None else json_text(result.output)


def _emit(event: AgentEvent) -> Emit:
    return Emit(event=event)


def _then(first: Transition, then: Transition) -> Transition:
    """Return `then`'s state, after the commands of `first` and then those of `then`."""
    return Transition(then.state, (*first.commands, *then.commands))


def _lugos(message: str, code: str) -> SerializableError:
    return SerializableError(name="LugosError", message=message, code=code)


def _parse(text: str) -> JsonValue:
    """Parse JSON text as `JSON.parse` does: `NaN` and `Infinity` are not JSON."""

    def refuse(constant: str) -> JsonValue:
        raise ValueError(f"{constant} is not JSON")

    parsed: JsonValue = json.loads(text, parse_constant=refuse)
    return parsed


def transition(state: RunState, input: LoopInput) -> Transition:
    """Return the next state and the commands that follow `input`; every decision is taken here."""
    if isinstance(input, Saved):
        # The held commands run up to the next save, which holds the rest in turn.
        saves = [at for at, command in enumerate(state.after) if isinstance(command, Persist)]
        upto = saves[0] + 1 if saves else len(state.after)
        return Transition(replace(state, after=state.after[upto:]), state.after[:upto])
    if isinstance(input, (LeaseLost, StoreFailed)):
        return _unsaved(state, input)
    if state.status == "finished":
        return Transition(state, ())
    match input:
        case Start():
            return _start(state, input)
        case ModelPart(message_id=message_id, part=part):
            return _receive_part(state, message_id, part)
        case ModelEnded():
            return _end_model_call(state)
        case Failed(error=error, request_sent=sent):
            return _fail(state, error, sent is not False)
        case OutputChecked(value=value, parsed=parsed, issues=issues):
            if issues:
                return _fail(state, _invalid_output("; ".join(issues)))
            return _end(state, value, parsed)
        case ModelAborted():
            # The model call was sent, so it is charged like a completed one; its reply is dropped.
            charged = _charge(state)
            return _then(charged, _finish(charged.state, "aborted"))
        case Aborted():
            return _finish(state, "aborted")
        case Loaded(exchanges=exchanges):
            return _next_step(_with_history(state, exchanges))
        case Prepared(request=request):
            return _prepared(state, request)
        case Appended(output=output, parsed=parsed):
            return _finish(state, "end", output, parsed)
        case ToolChecked(call=call):
            return _begin(state, call)
        case ToolSettled(index=index, outcome=outcome, begun=begun):
            settled = _settle_tool(state, index, outcome)
            # A journaled outcome reaches the run only once its settle is saved.
            if begun is None or not isinstance(outcome, (Returned, Attached, Coded, Threw)):
                return settled
            return _saving(
                SaveEntry(point="settle", entry=replace(begun, outcome=outcome)), settled
            )
        case Decided(consult=consult, decision=decision, request_id=request_id, effect=effect):
            then = _decide(state, consult, decision, request_id, effect)
            if isinstance(decision, Proceed):
                return then
            noted = _emit(DecisionMade(hook=consult.hook, decision=decision))
            return Transition(then.state, (noted, *then.commands))


def _start(state: RunState, input: Start) -> Transition:
    """Start a run; a new one is created at its first save point, before `run.started`."""
    started = replace(state, run_id=input.run_id, started_at=input.at)
    began = RunStarted(run_id=input.run_id, agent=state.agent, model=input.model)
    # A run aborted before it starts saves nothing.
    if input.aborted:
        return _ended(started, began, RunFinished(stop_reason="aborted"))
    if input.recovering is not None:
        next = _recover(started, input.recovering)
    elif input.approvals is not None:
        next = _resume(started, input.approvals)
    else:
        next = _first_step(started)
    then = Transition(next.state, (_emit(began), *next.commands))
    return then if input.approvals is not None else _checkpoint("created", started, then)


def _first_step(state: RunState) -> Transition:
    """Start a new run's first step: a conversation run loads its history first."""
    if state.conversation is None:
        return _next_step(state)
    return Transition(state, (LoadConversation(id=state.conversation.id),))


def _recover(state: RunState, recovering: Recovering) -> Transition:
    """Continue from the latest checkpoint after a process death (ADR 0008, section 5)."""
    if recovering.point == "created":
        return _first_step(state)
    if recovering.point == "model":
        # The lost model call was sent: it is charged its recomputed worst case and is not a step.
        # A prepared request is not saved: the untransformed one is charged, without the fit test.
        setup = state.setup
        if setup.prepares:
            setup = replace(setup, budget=replace(setup.budget, max_input_tokens=None))
        planned = _next_call(replace(state, setup=setup))
        charged = _charge(
            replace(state, worst_case=state.worst_case if planned is None else planned[1])
        )
        return _then(charged, _next_step(replace(charged.state, step=state.step - 1)))
    last = state.messages[-1] if state.messages else None
    parts = last.content if isinstance(last, AssistantMessage) else ()
    text = "".join(part.text for part in parts if isinstance(part, TextPart))
    calls = tuple(part for part in parts if isinstance(part, ToolCall))
    reply = Reply(message_id=recovering.message_id, text=text, tool_calls=calls)
    return _continue_reply(state, reply)


def _checkpoint(point: CheckpointPoint, state: RunState, then: Transition) -> Transition:
    """Save a checkpoint of `state` at `point`; the commands of `then` wait until it is applied."""
    return _saving(SaveState(point=point, state=serialize_run_state(state, point)), then)


def _ended(state: RunState, *events: AgentEvent) -> Transition:
    """Finish the run with these last events."""
    return Transition(replace(state, status="finished"), tuple(map(_emit, events)))


def _saving(save: Save, then: Transition) -> Transition:
    """Issue a save; the commands of `then` wait in the state until it is applied."""
    after = (*then.commands, *then.state.after)
    return Transition(replace(then.state, after=after), (Persist(save=save),))


def _unsaved(state: RunState, input: LeaseLost | StoreFailed) -> Transition:
    """End an execution whose save was fenced out or failed, without saving again.

    `run.started` still comes first when the created save held it. A failed save still reports the
    usage held behind it; a fenced one leaves it to the execution that holds the run (ADR 0020 §3).
    """
    kept = (RunStarted, UsageReported) if isinstance(input, StoreFailed) else (RunStarted,)
    held = [
        command.event
        for command in state.after
        if isinstance(command, Emit) and isinstance(command.event, kept)
    ]
    if isinstance(input, StoreFailed):
        error = _lugos(input.message, "run_store_failed")
    else:
        error = _lugos("another execution holds the run", "lease_lost")
    return _ended(replace(state, after=()), *held, RunFailed(error=error))


def _resume(state: RunState, approvals: Approvals) -> Transition:
    """Answer the approval requests of a restored state, then continue where the run stopped.

    An edited input replaces the model's for the tool call only; the transcript keeps the original.
    """
    first = state.requests[0] if state.requests else None
    next = replace(state, status="deciding", requests=(), cleared=())
    if first is not None and first.call is None:
        if isinstance(approvals.get(first.request_id), Approved):
            return _call_model(next)
        return _finish(next, "denied")
    answers: dict[str, tuple[JsonValue | Absent, JsonValue | Absent]] = {}
    attempts: dict[str, str] = {}
    for request in state.requests:
        index = next_index(state.batch, request)
        if index < 0:
            continue
        call = state.batch[index]
        answer = approvals.get(request.request_id)
        if not isinstance(answer, Approved):
            # A denied retry tells the model that the call may have run (ADR 0008, section 4).
            reason = "The approver denied this call."
            if isinstance(answer, Denied) and answer.reason is not None:
                reason = answer.reason
            if request.outcome_unknown is not None:
                result = _error_result(call, "tool_outcome_unknown", reason)
            else:
                result = _denied(call, reason)
            next = _with_result(next, index, result)
            continue
        # An approved ask allows one attempt, as an approved retry does (ADR 0010, section 4).
        if request.outcome_unknown is not None or request.elicitation is not None:
            attempts[call.call_id] = request.request_id
        edits = next.edits
        asked = request.call
        if answer.input is not UNSET:
            edits = {**edits, call.call_id: answer.input}
        elif asked is not None and asked.input != call.input:
            # A question about an edited call holds the edited input, and its retry keeps it.
            edits = {**edits, call.call_id: _held_input(request.request_id, asked)}
        journal = next.journal
        if request.elicitation is not None and request.outcome_unknown is None:
            # The attempt that returned an answered form is over, so its begin hides no effect.
            journal = tuple(
                entry
                for entry in journal
                if entry.key != _key_of(next, index)
                or entry.outcome is not None
                or entry.attempt == request.request_id
            )
        answers[call.call_id] = (answer.content, request.carry)
        next = replace(next, cleared=(*next.cleared, index), edits=edits, journal=journal)
    return _gate(next, answers, attempts)


def _held_input(request_id: str, call: ToolCall) -> JsonValue:
    """Read the input a request holds, if it can be written again; the model's never replaces it."""
    try:
        return _parse(exact_json_text(_parse(call.input)))
    except (ValueError, RecursionError) as error:
        message = f"the input approval request {request_id} holds cannot be read back: {error}"
        raise LugosConfigError(message) from error


def next_index(batch: tuple[ToolCall, ...], request: ApprovalRequest) -> int:
    """Return the batch index of the request's tool call, or -1."""
    call = request.call
    ids = [each.call_id for each in batch]
    return -1 if call is None or call.call_id not in ids else ids.index(call.call_id)


def _next_step(state: RunState) -> Transition:
    """Start the next step, unless the run has used all its steps; `beforeModel` runs first."""
    if state.step >= state.setup.budget.max_steps:
        return _finish(state, "max_steps")
    if "beforeModel" not in state.setup.hooks:
        return _call_model(state)
    consult = ConsultBeforeModel(step=state.step + 1)
    return Transition(replace(state, status="deciding"), (consult,))


def _next_call(
    state: RunState, prepared: PreparedRequest | None = None
) -> tuple[ModelRequest, Usage] | None:
    """Return the next model call's request and worst case, or None when it does not fit.

    The input bound excludes `max_output_tokens`. The messages and tools are the state's, or those
    of a prepared request.
    """
    request = ModelRequest(
        messages=state.messages if prepared is None else prepared.messages,
        tools=state.setup.tools if prepared is None else prepared.tools,
        tool_choice=state.setup.tool_choice,
        response_format=state.setup.format,
    )
    if prepared is None:
        input_tokens = request_bytes(request, state.message_bytes)
    else:
        input_tokens = request_byte_length(request, media_tokens=_media_tokens(state.setup))
    allowed = output_allowance(state.setup.budget, state.usage, input_tokens)
    if allowed < 1:
        return None
    if math.isinf(allowed):
        return request, Usage(input_tokens=input_tokens, output_tokens=0)
    bound = int(allowed)
    worst_case = Usage(input_tokens=input_tokens, output_tokens=bound)
    return replace(request, max_output_tokens=bound), worst_case


def _call_model(state: RunState) -> Transition:
    """Call the model, unless the model call's worst case does not fit the remaining budget.

    With a preparing middleware, the planned request goes through its pipeline first, once the
    budget checks that do not depend on the request pass: an output token and an input token left.
    """
    if not state.setup.prepares:
        return _send(state, _next_call(state))
    if output_allowance(state.setup.budget, state.usage, 1) < 1:
        return _finish(state, "budget")
    request = PreparedRequest(messages=state.messages, tools=state.setup.tools)
    prepare = PrepareModel(step=state.step + 1, request=request)
    return Transition(replace(state, status="deciding"), (prepare,))


def _system_of(messages: Sequence[Message]) -> list[tuple[int, str]]:
    """Return the system messages, with their indexes."""
    return [(at, m.content) for at, m in enumerate(messages) if isinstance(m, SystemMessage)]


def _prepared(state: RunState, request: PreparedRequest) -> Transition:
    """Check a prepared request (ADR 0016, section 3), then call the model with it.

    Its system messages must be unchanged, each of its tools one of the agent's specs, and its
    worst case within budget.
    """
    check: str | None = None
    if not _is_sequence(request.messages) or not _is_sequence(request.tools):
        check = "its messages and tools must be arrays"
    elif _system_of(request.messages) != _system_of(state.messages):
        check = "its system messages changed"
    else:
        specs = [json_text(write(ToolSpec, spec)) for spec in state.setup.tools]
        for spec in request.tools:
            if json_text(write(ToolSpec, spec)) not in specs:
                check = f"a tool spec is not one of the agent's: {spec.name}"
                break
    if check is None:
        prepared = PreparedRequest(messages=tuple(request.messages), tools=tuple(request.tools))
        offered = tuple(spec.name for spec in prepared.tools)
        return _send(replace(state, offered=offered), _next_call(state, prepared))
    message = f"the prepared request is invalid: {check}"
    return _fail(state, _lugos(message, "request_invalid"))


def _is_sequence(value: object) -> bool:
    return isinstance(value, (tuple, list))


def _send(state: RunState, planned: tuple[ModelRequest, Usage] | None) -> Transition:
    """Send a planned model call, the next step, or finish with `budget` when it does not fit."""
    if planned is None:
        return _finish(state, "budget")
    request, worst_case = planned
    next = replace(state, status="model", step=state.step + 1, worst_case=worst_case)
    commands = (_emit(StepStarted(step=next.step)), CallModel(request=request))
    return _checkpoint("model", next, Transition(next, commands))


def _receive_part(state: RunState, message_id: str, part: ModelStreamPart) -> Transition:
    reply = replace(state.reply, message_id=message_id)
    match part:
        case ProviderDataPart(source=source, data=data):
            if not is_json_value(data):
                message = "the model reply holds provider data that is not JSON"
                return _fail(state, _lugos(message, "provider_data_invalid"))
            provider_data = (*reply.provider_data, ProviderDataPart(source=source, data=data))
            return Transition(replace(state, reply=replace(reply, provider_data=provider_data)), ())
        case TextDeltaPart(delta=delta):
            # Held text waits for `afterModel`; in tool-only answer mode, it never reaches an event.
            live = state.setup.stream_text == "live"
            commands = (_emit(TextDelta(message_id=message_id, delta=delta)),) if live else ()
            return Transition(
                replace(state, reply=replace(reply, text=reply.text + delta)), commands
            )
        case ToolCall():
            calls = (*reply.tool_calls, part)
            return Transition(replace(state, reply=replace(reply, tool_calls=calls)), ())
        case FinishPart(finish_reason=reason, usage=usage):
            finished = replace(reply, finish_reason=reason)
            if usage is not None:
                finished = replace(finished, usage=usage)
            return Transition(replace(state, reply=finished), ())
        case ErrorPart(error=error, request_sent=sent):
            return _fail(state, to_serializable_error(error), sent is not False)


def _charge(state: RunState) -> Transition:
    """Charge the current model call; the model call is then over, so the state leaves `model`."""
    charged = _charging(state, state.reply.usage, state.worst_case)
    next = replace(charged.state, status="deciding", reply=EMPTY_REPLY)
    return Transition(next, charged.commands)


def _charging(
    state: RunState, reported: ReportedUsage | PartialUsage | None, worst: Usage
) -> Transition:
    """Charge reported usage.

    A count missing or not a non-negative integer is replaced by its worst case. A detail count is
    copied only when it is one, and never estimated. A report marked `estimated` stays so.
    """
    given = ReportedUsage() if reported is None else reported
    input_tokens = _counted(given.input_tokens)
    output_tokens = _counted(given.output_tokens)
    estimated = input_tokens is None or output_tokens is None
    usage = Usage(
        input_tokens=worst.input_tokens if input_tokens is None else input_tokens,
        output_tokens=worst.output_tokens if output_tokens is None else output_tokens,
        cached_input_tokens=_counted(given.cached_input_tokens),
        cache_write_input_tokens=_counted(given.cache_write_input_tokens),
        reasoning_tokens=_counted(given.reasoning_tokens),
        estimated=estimated or (isinstance(given, PartialUsage) and given.estimated is True),
    )
    next = replace(state, usage=add_usage(state.usage, usage))
    return Transition(next, (_emit(UsageReported(usage=usage)),))


def _counted(tokens: object) -> int | None:
    """Return a reported token count, unless it is not a non-negative integer (untrusted)."""
    if isinstance(tokens, float) and tokens.is_integer():
        tokens = int(tokens)
    if isinstance(tokens, bool) or not isinstance(tokens, int):
        return None
    return tokens if 0 <= tokens <= 2**53 - 1 else None


# Finish reasons of a reply the model did not complete; a stream without `finish` is one too.
_INCOMPLETE = (None, "length", "content-filter", "error", "interrupted")


def _end_model_call(state: RunState) -> Transition:
    """End a model call.

    An incomplete reply is charged, then fails the run with `model_incomplete`: its text is not an
    answer and its tool calls do not run.
    """
    finish = state.reply.finish_reason
    reason = None if finish is None else finish.unified
    if reason in _INCOMPLETE:
        detail = "no finish part" if reason is None else f"finish reason: {reason}"
        message = f"the model reply is incomplete ({detail})"
        return _fail(state, _lugos(message, "model_incomplete"))
    charged = _charge(state)
    if "afterModel" in state.setup.hooks:
        consult = ConsultAfterModel(step=state.step, reply=_assistant_message(state.reply))
        waiting = replace(charged.state, status="deciding", reply=state.reply)
        return _then(charged, Transition(waiting, (consult,)))
    return _then(charged, _after_reply(charged.state, state.reply))


def _assistant_message(reply: Reply) -> AssistantMessage:
    text = (TextPart(text=reply.text),) if reply.text else ()
    return AssistantMessage(content=(*reply.provider_data, *text, *reply.tool_calls))


def _after_reply(state: RunState, reply: Reply) -> Transition:
    """Keep the reply, saved before its held text.

    Its tool calls start, or the run ends with its text. A structured answer is parsed here, then
    validated by the shell; it is never retried. In tool-only answer mode, a reply without tool
    calls is dropped and fails with `tool_call_missing`.
    """
    end_on = state.setup.end_on
    if not reply.tool_calls and end_on is not None:
        message = f"the reply calls no tool, and only the end tool {end_on} ends the run"
        return _fail(state, _lugos(message, "tool_call_missing"))
    next = _with_message(state, _assistant_message(reply))
    return _checkpoint("reply", next, _continue_reply(next, reply))


def _continue_reply(next: RunState, reply: Reply) -> Transition:
    """Continue from a kept reply: its held text, then its tool calls or its output."""
    kept = _keep_reply(next, reply)
    if next.setup.stream_text != "held" or reply.text == "":
        return kept
    delta = _emit(TextDelta(message_id=reply.message_id or "", delta=reply.text))
    return Transition(kept.state, (delta, *kept.commands))


def _keep_reply(next: RunState, reply: Reply) -> Transition:
    if reply.tool_calls:
        return _start_tools(next, reply.tool_calls)
    if isinstance(next.setup.format, TextFormat):
        return _end(next, reply.text, reply.text)
    try:
        value = _parse(reply.text)
    except ValueError:
        return _fail(next, _invalid_output("not valid JSON"))
    return Transition(next, (CheckOutput(value=value),))


def _invalid_output(detail: str) -> SerializableError:
    return _lugos(f"the answer is not valid output: {detail}", "output_invalid")


def _decide(
    state: RunState, consult: Consult, decision: Decision, request_id: str, effect: Effect | None
) -> Transition:
    """Apply the per-hook outcome table of a non-terminal middleware chain (ADR 0002, 5)."""
    if isinstance(decision, Interrupt) and isinstance(
        consult, (ConsultAfterModel, ConsultAfterTool)
    ):
        message = f"{consult.hook} cannot interrupt a run"
        return _fail(
            state,
            SerializableError(name="LugosConfigError", message=message, code="config_invalid"),
        )
    match consult:
        case ConsultBeforeModel():
            match decision:
                case Proceed():
                    return _call_model(state)
                case Guide(feedback=feedback):
                    return _call_model(_with_feedback(state, feedback))
                case Deny():
                    return _finish(state, "denied")
                case Interrupt(reason=reason):
                    request = ApprovalRequest(request_id=request_id, reason=reason)
                    return _interrupt(replace(state, requests=(request,)))
        case ConsultAfterModel():
            reset = replace(state, reply=EMPTY_REPLY)
            if isinstance(decision, Proceed):
                return _after_reply(reset, state.reply)
            if isinstance(decision, Guide):
                return _next_step(_with_feedback(reset, decision.feedback))
            return _finish(reset, "denied")
        case ConsultBeforeTool(index=index, call=call):
            # A recovery asks the hook again: its answer changes no saved outcome, and what it
            # refuses of a begun call may have run (ADR 0008, section 5).
            entry = _entry_of(state, index)
            if isinstance(decision, Proceed) or (entry is not None and entry.outcome is not None):
                return _gate(replace(state, cleared=(*state.cleared, index)))
            if isinstance(decision, (Deny, Guide)):
                result = _decided_result(call, decision)
                if entry is not None:
                    text = decision.reason if isinstance(decision, Deny) else decision.feedback
                    result = _error_result(call, "tool_outcome_unknown", text)
                return _gate(_with_result(state, index, result))
            request = ApprovalRequest(
                request_id=request_id,
                reason=decision.reason,
                call=call,
                effect=effect,
                outcome_unknown=None if entry is None else OutcomeUnknown(key=entry.key),
            )
            return _gate(replace(state, requests=(*state.requests, request)))
        case ConsultAfterTool(index=index, call=call, result=result, end=end):
            proceed = isinstance(decision, Proceed)
            kept = _kept(state, index, end if proceed else UNSET)
            decided = result if proceed else _decided_result(call, decision)
            return _flush_results(_with_result(kept, index, decided))


def _with_feedback(state: RunState, feedback: str) -> RunState:
    return _with_message(state, UserMessage(content=(TextPart(text=feedback),)))


def _with_message(state: RunState, message: Message) -> RunState:
    message_bytes = state.message_bytes + message_length(message, _media_tokens(state.setup))
    return replace(state, messages=(*state.messages, message), message_bytes=message_bytes)


def _media_tokens(setup: Setup) -> int:
    """Return what the input bound counts for each media part of the run."""
    tokens = setup.budget.media_tokens
    return MEDIA_TOKENS if tokens is None else tokens


def _decided_result(call: ToolCall, decision: Decision) -> ToolResult:
    """Return a denial as a denied result, and guidance as the result's value."""
    if isinstance(decision, Guide):
        return ToolResult(
            call_id=call.call_id, name=call.name, kind="value", output=decision.feedback
        )
    return _denied(call, decision.reason if isinstance(decision, Deny) else "")


def _denied(call: ToolCall, message: str) -> ToolResult:
    output: JsonValue = {"code": "denied", "message": message}
    return ToolResult(call_id=call.call_id, name=call.name, kind="denied", output=output)


def _with_result(state: RunState, index: int, result: ToolResult) -> RunState:
    results = tuple(result if at == index else each for at, each in enumerate(state.results))
    return replace(state, results=results)


def _start_tools(state: RunState, batch: tuple[ToolCall, ...]) -> Transition:
    """Settle unknown names, tools the step did not offer and invalid JSON at once.

    The other tool calls go to `beforeTool` when a middleware implements it, else to the shell.
    """
    names = [tool.name for tool in state.setup.tools]
    cleared: list[int] = []
    results: list[ToolResult | None] = []
    for index, call in enumerate(batch):
        if call.name not in names:
            results.append(_error_result(call, "unknown_tool", f"Unknown tool: {call.name}"))
        elif state.offered is not None and call.name not in state.offered:
            message = f"Tool not offered at this step: {call.name}"
            results.append(_error_result(call, "tool_not_offered", message))
        elif not _parses(call.input):
            results.append(_error_result(call, "input_invalid", "Invalid input: not valid JSON"))
        else:
            cleared.append(index)
            results.append(None)
    calls = tuple(_emit(ToolCalled(call=call)) for call in batch)
    next = replace(
        state,
        status="deciding",
        batch=batch,
        results=tuple(results),
        emitted=0,
        cleared=tuple(cleared),
    )
    if "beforeTool" not in state.setup.hooks:
        ran = _gate(next)
        return Transition(ran.state, (*calls, *ran.commands))
    flushed = _flush_results(replace(next, cleared=()))
    consults = tuple(ConsultBeforeTool(step=state.step, index=at, call=batch[at]) for at in cleared)
    return Transition(flushed.state, (*calls, *flushed.commands, *consults))


def _parses(text: str) -> bool:
    try:
        _parse(text)
    except ValueError:
        return False
    return True


def _gate(
    state: RunState,
    answers: Mapping[str, tuple[JsonValue | Absent, JsonValue | Absent]] | None = None,
    attempts: Mapping[str, str] | None = None,
) -> Transition:
    """Send the cleared tool calls to the shell once no `beforeTool` decision is outstanding.

    Those whose outcome the journal holds are settled instead. On a resume, `answers` holds the
    elicitation answers and carries and `attempts` the approved asks and unknown outcomes, and every
    cleared call is approved.
    """
    undecided = any(
        _open(state, at) and at not in state.cleared for at in range(len(state.results))
    )
    if state.status != "deciding" or undecided:
        return Transition(state, ())
    calls: list[RunnableToolCall] = []
    journaled: list[tuple[int, JournaledOutcome]] = []
    for index, call in enumerate(state.batch):
        if index not in state.cleared:
            continue
        entry = _entry_of(state, index)
        if entry is not None and entry.outcome is not None:
            journaled.append((index, entry.outcome))
            continue
        attempt = None if attempts is None else attempts.get(call.call_id)
        # A begun call may have run: only an approval not yet attempted runs it again.
        unknown = entry is not None and (attempt is None or entry.attempt == attempt)
        answer, carry = (
            (UNSET, UNSET) if answers is None else answers.get(call.call_id, (UNSET, UNSET))
        )
        calls.append(
            replace(
                _runnable(state, index, call),
                approved=answers is not None,
                answer=answer,
                carry=carry,
                unknown=unknown,
                attempt=None if unknown else attempt or None,
            )
        )
    # The cleared indexes stay until the next batch or resume replaces them: `_interrupt` reads
    # them to tell the requests raised while the tools run apart.
    next_state = _flush_results(replace(state, status="tools"))
    for index, outcome in journaled:
        next_state = _then(next_state, _settle_tool(next_state.state, index, outcome))
    run = (RunTools(step=state.step, calls=tuple(calls)),) if calls else ()
    return Transition(next_state.state, (*next_state.commands, *run))


def _key_of(state: RunState, index: int) -> str:
    """Return the idempotency key of a tool call of the current batch."""
    return f"{state.run_id}:{state.step}:{index}"


def _entry_of(state: RunState, index: int) -> JournalEntry | None:
    """Return the entry the run's journal held for a tool call of the current batch at its start."""
    return next((entry for entry in state.journal if entry.key == _key_of(state, index)), None)


def _runnable(state: RunState, index: int, call: ToolCall) -> RunnableToolCall:
    """Return a batch tool call as the shell runs it: the approver's edit, else its input."""
    edited = state.edits[call.call_id] if call.call_id in state.edits else _parse(call.input)
    return RunnableToolCall(
        index=index, key=_key_of(state, index), call_id=call.call_id, name=call.name, input=edited
    )


def _begin(state: RunState, call: RunnableToolCall) -> Transition:
    """Save the begin of a checked `write` or `external` tool call, then have the shell run it."""
    entry = JournalEntry(key=call.key, attempt=call.attempt or None)
    execute = RunTools(step=state.step, calls=(replace(call, begun=entry),))
    return _saving(SaveEntry(point="begin", entry=entry), Transition(state, (execute,)))


def _settle_tool(state: RunState, index: int, outcome: ToolOutcome) -> Transition:
    """Settle a tool call, after charging the usage it reported: a missing count is zero."""
    usage = outcome.usage
    if usage is None or state.status != "tools":
        return _settle(state, index, outcome)
    reported = replace(
        usage,
        input_tokens=0 if usage.input_tokens is None else usage.input_tokens,
        output_tokens=0 if usage.output_tokens is None else usage.output_tokens,
    )
    charged = _charging(state, reported, ZERO_USAGE)
    return _then(charged, _settle(charged.state, index, outcome))


def _settle(state: RunState, index: int, outcome: ToolOutcome) -> Transition:
    if state.status != "tools" or not 0 <= index < len(state.batch):
        return Transition(state, ())
    call = state.batch[index]
    edited = state.edits.get(call.call_id, UNSET)
    # A question about the call shows the input it runs with.
    shown = call if edited is UNSET else replace(call, input=exact_json_text(edited))
    entry = _entry_of(state, index)
    if isinstance(outcome, UnknownOutcome) and outcome.idempotent:
        # An idempotent tool runs again with the same key, as part of the attempt that began; any
        # other call waits for a human.
        attempt = None if entry is None else entry.attempt
        return _begin(state, replace(_runnable(state, index, call), attempt=attempt))
    if isinstance(outcome, (ApprovalNeeded, UnknownOutcome)):
        # A begin loaded from the journal may have run, whatever this attempt asks.
        request = ApprovalRequest(
            request_id=outcome.request_id,
            reason=f"{call.name} may have run: its outcome is unknown",
            call=shown,
            effect=outcome.effect,
            outcome_unknown=None if entry is None else OutcomeUnknown(key=entry.key),
        )
        if isinstance(outcome, ApprovalNeeded):
            asks = "approval" if outcome.elicitation is None else "an answer"
            request = replace(
                request,
                reason=f"{call.name} needs {asks}",
                elicitation=outcome.elicitation,
                carry=outcome.carry,
            )
        return _flush_results(replace(state, requests=(*state.requests, request)))
    end: JsonValue | Absent = UNSET
    match outcome:
        case Returned(value=value):
            output = value if edited is UNSET else {"editedInput": edited, "output": value}
            result = ToolResult(call_id=call.call_id, name=call.name, kind="value", output=output)
            # Only a value the end tool returned can end the run; `afterTool` still decides last.
            if call.name == state.setup.end_on:
                end = value
        case Attached(value=value, content=content):
            output = value if edited is UNSET else {"editedInput": edited, "output": value}
            result = ToolResult(
                call_id=call.call_id, name=call.name, kind="content", output=output, content=content
            )
            # The end tool's value is the run's output, which is JSON: tool content cannot be one.
            if call.name == state.setup.end_on:
                reason = "the end tool cannot return tool content: the run output is JSON"
                result = _error_result(call, "tool_failed", reason)
        case Coded(code=code, message=message):
            result = _error_result(call, code, message)
        case Threw(error=error):
            result = _error_result(call, "tool_failed", f"{error.name}: {error.message}")
        case InvalidInput(issues=issues):
            result = _error_result(call, "input_invalid", f"Invalid input: {'; '.join(issues)}")
    if "afterTool" not in state.setup.hooks:
        return _flush_results(_with_result(_kept(state, index, end), index, result))
    consult = ConsultAfterTool(step=state.step, index=index, call=call, result=result, end=end)
    return Transition(state, (consult,))


def _kept(state: RunState, index: int, end: JsonValue | Absent) -> RunState:
    """Record an end value, unless a later call of the batch, in reply order, already did."""
    if end is UNSET or (state.end_output is not None and state.end_output.index > index):
        return state
    return replace(state, end_output=EndValue(value=end, index=index))


def _flush_results(state: RunState) -> Transition:
    """Emit settled results in call order; once the batch is complete, send them to the model."""
    commands: list[Command] = []
    emitted = state.emitted
    while emitted < len(state.results) and (result := state.results[emitted]) is not None:
        commands.append(_emit(ToolResultReported(result=result)))
        emitted += 1
    if any(_open(state, at) for at in range(len(state.results))):
        return Transition(replace(state, emitted=emitted), tuple(commands))
    content = tuple(result for result in state.results if result is not None)
    answered = _with_message(state, ToolMessage(content=content))
    # A recorded end value ends the run once the batch is flushed, before any step limit.
    if state.requests:
        next = _interrupt(replace(state, emitted=emitted))
    elif state.end_output is not None:
        next = _end(answered, state.end_output.value, state.end_output.value)
    else:
        next = _next_step(replace(answered, batch=(), results=(), emitted=0, edits={}))
    return Transition(next.state, (*commands, *next.commands))


def _open(state: RunState, index: int) -> bool:
    """Tell whether a tool call is open: it has no result and waits for no approval."""
    call_id = state.batch[index].call_id
    asked = any(r.call is not None and r.call.call_id == call_id for r in state.requests)
    return state.results[index] is None and not asked


def _interrupt(state: RunState) -> Transition:
    """Save the interrupt state, then emit one `interrupt` per approval request with it.

    The requests `beforeTool` raised come first, in call order; those raised while the tools ran
    follow in call order, with the ids drawn for them in draw order, whatever the settle order
    (ADR 0020 §2).
    """
    calls = [call.call_id for call in state.batch]

    def at(request: ApprovalRequest) -> int:
        call_id = None if request.call is None else request.call.call_id
        return calls.index(call_id) if call_id in calls else -1

    # Settled calls reach the core in the order their ids were drawn: the shell draws an id just
    # before it settles the call, and feeds the settled calls in the order they settled.
    drawn = [request for request in state.requests if at(request) in state.cleared]
    ordered = sorted(drawn, key=at)
    requests = (
        *(request for request in state.requests if at(request) not in state.cleared),
        *(
            replace(request, request_id=each.request_id)
            for request, each in zip(ordered, drawn, strict=True)
        ),
    )
    state = replace(state, requests=requests)
    saved = serialize_run_state(state)
    asked = [Interrupted(request=request, state=saved) for request in state.requests]
    then = _ended(state, *asked, RunFinished(stop_reason="interrupted"))
    return _saving(SaveState(point="interrupt", state=saved), then)


def _error_result(call: ToolCall, code: ToolErrorCode, message: str) -> ToolResult:
    output: JsonValue = {"code": code, "message": message}
    return ToolResult(call_id=call.call_id, name=call.name, kind="error", output=output)


def _with_history(state: RunState, exchanges: Sequence[ConversationExchange]) -> RunState:
    """Place the loaded exchanges after the system message and before the run's input.

    Each is a user message holding a text input as one text part and parts as they are, then an
    assistant message holding a string output as is, any other as its JSON text.
    """
    history: list[Message] = []
    for exchange in exchanges:
        output = exchange.output
        answer = output if isinstance(output, str) else json_text(output)
        history.append(UserMessage(content=input_parts(exchange.input)))
        history.append(AssistantMessage(content=(TextPart(text=answer),)))
    added = sum(message_length(each, _media_tokens(state.setup)) for each in history)
    messages = (*state.messages[:-1], *history, *state.messages[-1:])
    return replace(state, messages=messages, message_bytes=state.message_bytes + added)


def _end(state: RunState, output: JsonValue, stored: JsonValue) -> Transition:
    """End with `end`, after appending the exchange when the run belongs to a conversation."""
    if state.conversation is None:
        return _finish(state, "end", output, stored)
    conversation = state.conversation
    exchange = ConversationExchange(run_id=state.run_id, input=conversation.input, output=stored)
    append = AppendConversation(id=conversation.id, exchange=exchange, output=output)
    return Transition(state, (append,))


def _finish(
    state: RunState,
    stop_reason: StopReason,
    output: JsonValue | Absent = UNSET,
    parsed: JsonValue | Absent = UNSET,
) -> Transition:
    """Save the end, with the output as JSON data (`parsed`), then emit `run.finished`."""
    event = RunFinished(stop_reason=stop_reason, output=output)
    end = StopEnd(stop_reason=stop_reason, output=parsed)
    return _saving(SaveEnd(state=serialize_run_state(state), end=end), _ended(state, event))


def _fail(state: RunState, error: SerializableError, sent: bool = True) -> Transition:
    """End the run with `run.error`.

    A model call still in progress is charged first, unless its request was never sent.
    """
    charged = _charge(state) if state.status == "model" and sent else Transition(state, ())
    failed = _ended(charged.state, RunFailed(error=error))
    end = SaveEnd(state=serialize_run_state(charged.state), end=ErrorEnd(error=error))
    return _then(charged, _saving(end, failed))
