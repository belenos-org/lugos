# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""Agents and their runs."""

from collections.abc import AsyncGenerator, Sequence
from dataclasses import dataclass, replace
from typing import Literal, Never, Protocol

from .._domain.budget import Budget
from .._domain.content import ContentPart, RunInput, input_parts, parts_problem
from .._domain.decision import (
    ApprovalAnswer,
    ApprovalRequest,
    Approvals,
    Approved,
    Denied,
    HookName,
)
from .._domain.errors import LugosConfigError
from .._domain.events import AgentEvent
from .._domain.json import UNSET, JsonSchema, JsonValue
from .._domain.messages import Message, SystemMessage, UserMessage
from .._domain.model_call import JsonFormat, NamedTool, TextFormat, ToolChoice, ToolSpec
from .._domain.run_state import ConversationRef, SerializedRunState
from .._domain.transition import Recovering, Setup, Start, initial_run_state, restore_run_state
from .._ports.abort import AbortController, AbortSignal
from .._ports.clock import Clock, IdGen
from .._ports.conversation_store import ConversationStore
from .._ports.middleware import Middleware
from .._ports.model import ModelPort
from .._ports.run_store import SavePort
from .._ports.tool import Tool, Validator
from .clock import system_clock
from .ids import random_ids
from .loop import LoopSetup, run_loop
from .run_handle import RunHandle

_HOOKS: tuple[tuple[HookName, str], ...] = (
    ("beforeModel", "before_model"),
    ("afterModel", "after_model"),
    ("beforeTool", "before_tool"),
    ("afterTool", "after_tool"),
)


@dataclass(frozen=True, slots=True, kw_only=True)
class OutputSchema:
    """The schema of a structured answer: the JSON Schema the model sees, and its validator.

    The validator gets the parsed answer and gives the run's output, which must be JSON data.
    """

    schema: JsonSchema
    # The validator returns JSON data, so it cannot turn the answer into another kind of object
    # (divergence D-4).
    validate: Validator[JsonValue]


@dataclass(frozen=True, slots=True, kw_only=True)
class Conversation:
    """The conversation a run belongs to.

    A new run loads the last `last` exchanges (10 by default) of conversation `id` and appends its
    own exchange when it ends with `end`. A resume takes the store only: it never loads, and
    appends under the id its state carries.
    """

    store: ConversationStore
    id: str | None = None
    last: int | None = None


# The reference's `Agent` interface has two Python names: `Agent` and this protocol (D-58).
class RunnableAgent(Protocol):
    """What every consumer of an agent takes: an `Agent`, a wrapped one, or one that runs like it.

    A traced, audited or scored agent, or a class of the caller's own with this `name` and `run`,
    fits it with no base class, so it goes wherever an `Agent` goes.
    """

    @property
    def name(self) -> str:
        """The agent's name."""
        ...

    def run(
        self,
        input: RunInput | None = None,
        *,
        context: object = None,
        signal: AbortSignal | None = None,
        model: ModelPort | None = None,
        resume: SerializedRunState | None = None,
        approvals: Approvals | None = None,
        conversation: Conversation | None = None,
        durable: SavePort | None = None,
    ) -> RunHandle:
        """Start a run; nothing happens until its handle is iterated or awaited."""
        ...


class Agent:
    """An immutable agent definition, made by `define_agent`. It holds no run state."""

    def __init__(
        self,
        name: str,
        instructions: str | None,
        model: ModelPort,
        loop: tuple[
            tuple[Tool[Never], ...], int, tuple[Middleware, ...], Validator[JsonValue] | None
        ],
        setup: Setup,
        clock: Clock,
        ids: IdGen,
    ) -> None:
        """Keep the checked configuration; use `define_agent`."""
        self.name: str = name
        self._instructions = instructions
        self._model = model
        self._tools, self._max_parallel_tools, self._middleware, self._check_output = loop
        self._setup = setup
        self._clock = clock
        self._ids = ids

    def run(
        self,
        input: str | Sequence[ContentPart] | None = None,
        *,
        context: object = None,
        signal: AbortSignal | None = None,
        model: ModelPort | None = None,
        resume: SerializedRunState | None = None,
        approvals: Approvals | None = None,
        conversation: Conversation | None = None,
        durable: SavePort | None = None,
    ) -> RunHandle:
        """Start a run on `input`; nothing happens until its handle is iterated or awaited.

        `input` is a text or the parts of the user message; a faulty part raises
        `LugosConfigError` naming its index and rule.
        `context` is the caller's own value, given to tools and hooks. `signal` aborts the run.
        `model` replaces the agent's model for this run only; it must have the same `id`.
        """
        run_model = self._model if model is None else model
        if run_model.id != self._model.id:
            raise LugosConfigError(
                f"a per-run model must have the id {self._model.id}, not {run_model.id}"
            )
        if resume is None:
            if input is None:
                raise LugosConfigError("run needs an input or a state to resume")
            if not isinstance(input, str):
                input = tuple(input)
                problem = parts_problem(input, "run input")
                if problem is not None:
                    raise LugosConfigError(problem)
            messages: list[Message] = [UserMessage(content=input_parts(input))]
            if self._instructions is not None:
                messages.insert(0, SystemMessage(content=self._instructions))
            if conversation is not None and not conversation.id:
                raise LugosConfigError("a new run with a conversation needs a conversation.id")
            state = initial_run_state(self.name, messages, self._setup)
            if conversation is not None and conversation.id:
                state = replace(
                    state, conversation=ConversationRef(id=conversation.id, input=input)
                )
        else:
            if input is not None or resume.version != 1:
                raise LugosConfigError("a resumed run takes no input and a state of version 1")
            answers = approvals or {}
            unfit = next(
                (r for r in resume.approvals if not _fits(r, answers.get(r.request_id))), None
            )
            if unfit is not None:
                raise LugosConfigError(f"no answer to approval request {unfit.request_id} fits it")
            saved = None if resume.conversation is None else resume.conversation.id
            given = None if conversation is None else conversation.id or saved
            if saved is not None and given != saved:
                raise LugosConfigError(
                    f"resume conversation {saved} with conversation: {{ store }}"
                )
            if resume.saved is not None and durable is None:
                raise LugosConfigError(
                    "a checkpoint resumes only with durable, whose journal it needs"
                )
            state = restore_run_state(self.name, resume, self._setup)
        if durable is not None:
            state = replace(state, journal=tuple(durable.journal))
        last = 1 if conversation is None or conversation.last is None else conversation.last
        if not _whole(last, 1):
            raise LugosConfigError(f"conversation.last must be a positive integer, not {last}")
        last_or_ten = 10 if conversation is None or conversation.last is None else last
        stop = AbortController()
        run_signal = stop.signal if signal is None else AbortSignal.any((signal, stop.signal))

        async def events() -> AsyncGenerator[AgentEvent, None]:
            start = Start(
                run_id=self._ids.next() if resume is None else resume.run_id,
                at=self._clock.now(),
                model=run_model.id,
                approvals=None if resume is None else approvals or {},
                recovering=None
                if resume is None or resume.saved is None
                else Recovering(point=resume.saved, message_id=self._ids.next()),
            )
            setup = LoopSetup(
                model=run_model,
                tools=self._tools,
                max_parallel_tools=self._max_parallel_tools,
                middleware=self._middleware,
                context=context,
                ids=self._ids,
                check_output=self._check_output,
                conversation=None if conversation is None else (conversation.store, last_or_ten),
                durable=durable,
                signal=run_signal,
                state=state,
                start=start,
            )
            async for event in run_loop(setup):
                yield event

        return RunHandle(events(), stop.abort)


def define_agent(
    *,
    name: str,
    model: ModelPort,
    budget: Budget,
    instructions: str | None = None,
    tools: Sequence[Tool[Never]] = (),
    max_parallel_tools: int = 4,
    middleware: Sequence[Middleware] = (),
    clock: Clock | None = None,
    ids: IdGen | None = None,
    output: OutputSchema | None = None,
    tool_choice: ToolChoice | None = None,
    end_on: str | None = None,
    stream_text: Literal["live", "held"] | None = None,
) -> Agent:
    """Check the configuration and return an agent. It performs no I/O and starts nothing.

    `clock` and `ids` default to the system time and random UUIDs; `max_parallel_tools` bounds the
    tool calls of one reply that run at the same time. Middleware hooks run in declaration order.
    Raises `LugosConfigError` for limits that are not a positive number of steps and of parallel
    tool calls or non-negative token counts, and for two tools of the same name.
    """
    if not _whole(max_parallel_tools, 1):
        raise LugosConfigError(
            f"maxParallelTools must be a positive integer, not {max_parallel_tools}"
        )
    if not _whole(budget.max_steps, 1):
        raise LugosConfigError(f"maxSteps must be a positive integer, not {budget.max_steps}")
    for limit, tokens in (
        ("maxInputTokens", budget.max_input_tokens),
        ("maxOutputTokens", budget.max_output_tokens),
        ("mediaTokens", budget.media_tokens),
    ):
        if tokens is not None and not _whole(tokens, 0):
            raise LugosConfigError(f"{limit} must be a non-negative integer, not {tokens}")
    # A later tool would silently replace an earlier one of the same name.
    names = [tool.name for tool in tools]
    twice = next((each for at, each in enumerate(names) if each in names[:at]), None)
    if twice is not None:
        raise LugosConfigError(f"two tools are named {twice}")
    if end_on is not None and output is not None:
        raise LugosConfigError("endOn and output exclude each other: the end tool gives the output")
    choice = tool_choice or ("auto" if end_on is None else "required")
    # A run that must call a tool can only end through an end tool, which 'none' cannot call.
    if choice == ("required" if end_on is None else "none"):
        raise LugosConfigError("toolChoice 'required' needs endOn, and 'none' excludes it")
    if isinstance(choice, NamedTool) and choice.name != end_on:
        raise LugosConfigError(f"toolChoice may name only the end tool, not {choice.name}")
    if end_on is not None and end_on not in names:
        raise LugosConfigError(f"endOn names an unknown tool: {end_on}")
    if end_on is not None and stream_text == "live":
        raise LugosConfigError("streamText cannot be 'live' with endOn")
    hooks: tuple[HookName, ...] = tuple(
        hook
        for hook, attribute in _HOOKS
        if any(getattr(each, attribute) is not None for each in middleware)
    )
    setup = Setup(
        budget=budget,
        tools=tuple(
            ToolSpec(name=tool.name, description=tool.description, input_schema=tool.input_schema)
            for tool in tools
        ),
        hooks=hooks,
        prepares=any(each.prepare_model is not None for each in middleware),
        format=TextFormat() if output is None else JsonFormat(schema=output.schema),
        tool_choice=choice,
        end_on=end_on,
        stream_text="none" if end_on is not None else stream_text or "live",
    )
    check = None if output is None else output.validate
    loop = (tuple(tools), max_parallel_tools, tuple(middleware), check)
    clock = system_clock if clock is None else clock
    return Agent(name, instructions, model, loop, setup, clock, random_ids if ids is None else ids)


def _fits(request: ApprovalRequest, answer: ApprovalAnswer | None) -> bool:
    """Whether an answer fits its request.

    An elicitation is approved with `content` and no `input`, or denied; any other request takes
    neither `content` nor `action`, and the retry of an unknown outcome, which keeps its
    idempotency key, takes no `input`.
    """
    match answer:
        case Approved(input=edited, content=content):
            if request.elicitation is not None:
                return edited is UNSET and content is not UNSET
            return content is UNSET and (request.outcome_unknown is None or edited is UNSET)
        case Denied(action=action):
            return request.elicitation is not None or action is None
        case None:
            return False


def _whole(value: object, least: int) -> bool:
    """Whether `value` is an integer, not a boolean, at least `least`."""
    return isinstance(value, int) and not isinstance(value, bool) and value >= least
