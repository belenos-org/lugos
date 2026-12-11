# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""Spans as a pure fold over a run's events (ADR 0010, section 5).

Each event and the time it was observed give the next state and the span operations to apply.
The runtime applies them to the caller's tracer; this module knows nothing of OpenTelemetry.
"""

import json
from collections.abc import Callable
from dataclasses import dataclass, field, replace
from typing import Literal

from lugos.core import (
    UNSET,
    AgentEvent,
    ImagePart,
    Interrupted,
    JsonValue,
    ObjectDelta,
    RunFailed,
    RunFinished,
    RunInput,
    RunStarted,
    StepStarted,
    TextDelta,
    TextPart,
    ToolCalled,
    ToolResultReported,
    UsageReported,
    json_text,
)

from .ports import Attributes, SpanKind

GEN_AI_SEMCONV = "v0.1.0"
"""The version of the GenAI semantic conventions the spans follow."""

# Attribute names of semantic-conventions-genai v0.1.0, copied rather than imported.
OPERATION = "gen_ai.operation.name"
PROVIDER = "gen_ai.provider.name"
MODEL = "gen_ai.request.model"
AGENT = "gen_ai.agent.name"
INPUT_TOKENS = "gen_ai.usage.input_tokens"
OUTPUT_TOKENS = "gen_ai.usage.output_tokens"
ERROR_TYPE = "error.type"
#: The detail counts of a model call's usage and their recommended inference-span attributes.
DETAILS = (
    ("cached_input_tokens", "gen_ai.usage.cache_read.input_tokens"),
    ("cache_write_input_tokens", "gen_ai.usage.cache_write.input_tokens"),
    ("reasoning_tokens", "gen_ai.usage.reasoning.output_tokens"),
)

RedactWhere = Literal["user", "assistant", "tool.arguments", "tool.result"]
"""Where a recorded text comes from: the run's input or output, a tool call or a tool result."""

Redact = Callable[[str, RedactWhere], str]
"""The caller's redaction: the text with what must not be recorded replaced. Synchronous."""


@dataclass(frozen=True, slots=True, kw_only=True)
class Prompt:
    """The caller's prompt name and version, recorded on each `chat` span only."""

    name: str
    version: str


@dataclass(frozen=True, slots=True, kw_only=True)
class StartOp:
    """Start the span `key` (`agent`, `chat:<step>` or `tool:<call id>`) at `at`, in ms."""

    key: str
    name: str
    kind: SpanKind
    attributes: Attributes
    at: int


@dataclass(frozen=True, slots=True, kw_only=True)
class SetOp:
    """Set attributes on the open span `key`."""

    key: str
    attributes: Attributes
    at: int


@dataclass(frozen=True, slots=True, kw_only=True)
class EndOp:
    """End the span `key` with `attributes`; `failed` makes its status ERROR."""

    key: str
    attributes: Attributes
    failed: bool
    at: int


SpanOp = StartOp | SetOp | EndOp

#: The run's own failures after a complete reply: the model call itself succeeded.
AFTER_REPLY = ("tool_call_missing", "output_invalid", "run_store_failed", "lease_lost")


@dataclass(frozen=True, slots=True, kw_only=True)
class Chat:
    """The open model call: its span key, when it started, and whether a chunk arrived."""

    key: str
    at: int
    chunked: bool = False


@dataclass(frozen=True, slots=True, kw_only=True)
class Pending:
    """A tool call's span, not started yet: its name, attributes and start time."""

    name: str
    attributes: Attributes
    at: int


#: The refusals of a tool name the model gave: model output, recorded only with content.
REFUSED = ("unknown_tool", "tool_not_offered")
OTHER_TOOL = "_OTHER"
"""The value of `gen_ai.tool.name` for a name that is none of the agent's tools."""


def refused_name(kind: str, output: JsonValue) -> bool:
    """Return whether a tool result refuses its tool's name: model output, not a tool's."""
    return kind == "error" and code_of(output) in REFUSED


@dataclass(frozen=True, slots=True, kw_only=True)
class Held:
    """The model call that just ended, its `end` held until the next event."""

    key: str
    attributes: Attributes
    at: int
    estimated: bool


@dataclass(frozen=True, slots=True, kw_only=True)
class TraceState:
    """The fold's state; `input` and `conversation` are the run's, the rest the caller's options."""

    content: Literal["none", "span"]
    input: RunInput | None = None
    conversation: str | None = None
    agent_id: str | None = None
    run_attributes: Attributes | None = None
    prompt: Prompt | None = None
    redact: Redact | None = None
    #: `gen_ai.agent.name`, `gen_ai.agent.id` and `gen_ai.conversation.id`, on every span.
    shared: Attributes = field(default_factory=lambda: {})
    #: The provider and model names of the run's model.
    model: tuple[str, str] | None = None
    #: The keys of the open spans, in the order they started.
    open: tuple[str, ...] = ()
    chat: Chat | None = None
    #: The model call that just ended: a `run.error` right after it is its own failure.
    held: Held | None = None
    #: The tool calls whose span waits for their result, by span key: the result tells whether
    #: the name is one of the agent's tools, and so whether the span may carry it.
    pending: tuple[tuple[str, Pending], ...] = ()
    tokens: tuple[int, int] = (0, 0)


Step = tuple[TraceState, list[SpanOp]]


def spans(state: TraceState, event: AgentEvent, now: int) -> Step:
    """Fold one event, observed at `now` in ms.

    A model call that ended just before is ended first: with status ERROR and `error.type` when
    the event is a `run.error` that is its own failure (the reply was incomplete, or its usage is
    an estimate, which the core charges for a model call that failed before its `finish`, and the
    error is not one the run raises after a complete reply).
    """
    held = state.held
    if held is None:
        return _fold(state, event, now)
    error = (event.error.code or event.error.name) if isinstance(event, RunFailed) else None
    failed = error is not None and (
        error == "model_incomplete" or (held.estimated and error not in AFTER_REPLY)
    )
    attributes = {**held.attributes, ERROR_TYPE: error} if failed else held.attributes
    ended = EndOp(key=held.key, attributes=attributes, failed=failed, at=held.at)
    next_state, ops = _fold(replace(state, held=None), event, now)
    return next_state, [ended, *ops]


def _fold(state: TraceState, event: AgentEvent, now: int) -> Step:
    span = state.content == "span"

    def start(source: TraceState, key: str, name: str, attributes: Attributes) -> Step:
        kind: SpanKind = "client" if key.startswith("chat:") else "internal"
        op = StartOp(key=key, name=name, kind=kind, attributes=attributes, at=now)
        return replace(source, open=(*source.open, key)), [op]

    match event:
        case RunStarted(run_id=run_id, agent=agent, model=model_id):
            model = None if model_id is None else split(model_id)
            shared: dict[str, JsonValue] = {AGENT: agent}
            if state.agent_id is not None:
                shared["gen_ai.agent.id"] = state.agent_id
            if state.conversation is not None:
                shared["gen_ai.conversation.id"] = state.conversation
            # The caller's attributes first, so that lugos's own overwrite them.
            attributes = {**(state.run_attributes or {}), OPERATION: "invoke_agent", **shared}
            if model is not None:
                attributes[MODEL] = model[1]
            attributes["lugos.run.id"] = run_id
            if span and state.input is not None:
                given = state.input
                _put(attributes, "gen_ai.input.messages", lambda: [_user_message(state, given)])
            return start(
                replace(state, shared=shared, model=model or state.model),
                "agent",
                f"invoke_agent {agent}",
                attributes,
            )
        case StepStarted(step=step):
            key = f"chat:{step}"
            attributes: dict[str, JsonValue] = {OPERATION: "chat"}
            if state.model is not None:
                attributes |= {PROVIDER: state.model[0], MODEL: state.model[1]}
            attributes["gen_ai.request.stream"] = True
            if state.prompt is not None:
                attributes["gen_ai.prompt.name"] = state.prompt.name
                attributes["gen_ai.prompt.version"] = state.prompt.version
            attributes |= {**state.shared, "lugos.step": step}
            name = "chat" if state.model is None else f"chat {state.model[1]}"
            return start(replace(state, chat=Chat(key=key, at=now)), key, name, attributes)
        case TextDelta() | ObjectDelta():
            chat = state.chat
            if chat is None or chat.chunked:
                return state, []
            first = {"gen_ai.response.time_to_first_chunk": max(0, now - chat.at) / 1000}
            op = SetOp(key=chat.key, attributes=first, at=now)
            return replace(state, chat=replace(chat, chunked=True)), [op]
        case UsageReported(usage=usage):
            input_tokens, output_tokens = state.tokens
            tokens = (input_tokens + usage.input_tokens, output_tokens + usage.output_tokens)
            if state.chat is None:
                return replace(state, tokens=tokens), []
            reported: dict[str, JsonValue] = {}
            if not usage.estimated:
                reported = {INPUT_TOKENS: usage.input_tokens, OUTPUT_TOKENS: usage.output_tokens}
            # Each detail only when present and non-zero, as the conventions recommend.
            for key, name in DETAILS:
                count: int | None = getattr(usage, key)
                if count:
                    reported[name] = count
            key = state.chat.key
            still = tuple(each for each in state.open if each != key)
            held = Held(key=key, attributes=reported, at=now, estimated=usage.estimated)
            return replace(state, tokens=tokens, chat=None, open=still, held=held), []
        case ToolCalled(call=call):
            # The span starts at the call, once its result says whether the name may be recorded.
            attributes = _tool(state, call.name, call.call_id)
            if span:
                parsed = _parsed(call.input)
                _put(
                    attributes,
                    "gen_ai.tool.call.arguments",
                    lambda: _redacted(state, parsed, "tool.arguments"),
                )
            waiting = Pending(name=call.name, attributes=attributes, at=now)
            return replace(state, pending=(*state.pending, (f"tool:{call.call_id}", waiting))), []
        case ToolResultReported(result=result):
            # A resumed segment emits the result of a call whose `tool.call` an earlier one had.
            key = f"tool:{result.call_id}"
            called = dict(state.pending).get(key)
            pending = tuple(each for each in state.pending if each[0] != key)
            if called is None:
                resumed = {**_tool(state, result.name, result.call_id), "lugos.resumed": True}
                called = Pending(name=result.name, attributes=resumed, at=now)
            name = f"execute_tool {called.name}"
            named: dict[str, JsonValue] = dict(called.attributes)
            if refused_name(result.kind, result.output):
                name = "execute_tool"
                named["gen_ai.tool.name"] = OTHER_TOOL
                if span:
                    named["lugos.tool.requested_name"] = called.name
            opened = _start_at(replace(state, pending=pending), key, name, named, called.at)
            attributes: dict[str, JsonValue] = {}
            if result.kind == "error":
                attributes[ERROR_TYPE] = code_of(result.output)
            elif result.kind == "denied":
                attributes["lugos.tool.result"] = "denied"
            elif span:
                output = result.output
                _put(
                    attributes,
                    "gen_ai.tool.call.result",
                    lambda: _redacted(state, output, "tool.result"),
                )
            ended, ops = _end(opened[0], key, attributes, result.kind == "error", now)
            return ended, [*opened[1], *ops]
        case Interrupted():
            # A tool call waiting for approval is marked, its span still waiting for its result.
            marked = tuple(
                (key, replace(each, attributes={**each.attributes, "lugos.interrupted": True}))
                for key, each in state.pending
            )
            return replace(state, pending=marked), []
        case RunFinished(stop_reason=stop_reason, output=output):
            attributes: dict[str, JsonValue] = {"lugos.stop_reason": stop_reason}
            if span and output is not UNSET:
                answer = output
                _put(
                    attributes,
                    "gen_ai.output.messages",
                    lambda: [_message("assistant", _redacted(state, answer, "assistant"))],
                )
            return _end_all(state, attributes, None, now)
        case RunFailed(error=error):
            return _end_all(state, {}, error.code or error.name, now)
        case _:
            return state, []


def trace_state(
    *,
    content: Literal["none", "span"],
    input: RunInput | None = None,
    conversation: str | None = None,
    agent_id: str | None = None,
    run_attributes: Attributes | None = None,
    prompt: Prompt | None = None,
    redact: Redact | None = None,
) -> TraceState:
    """Return the state before a run's first event; `input` and `conversation` are the run's."""
    return TraceState(
        content=content,
        input=input,
        conversation=conversation,
        agent_id=agent_id,
        run_attributes=run_attributes,
        prompt=prompt,
        redact=redact,
    )


def _end(state: TraceState, key: str, attributes: Attributes, failed: bool, at: int) -> Step:
    still = tuple(each for each in state.open if each != key)
    return replace(state, open=still), [EndOp(key=key, attributes=attributes, failed=failed, at=at)]


def _start_at(state: TraceState, key: str, name: str, attributes: Attributes, at: int) -> Step:
    """Start the span `key` at `at`, a time already past."""
    kind: SpanKind = "client" if key.startswith("chat:") else "internal"
    op = StartOp(key=key, name=name, kind=kind, attributes=attributes, at=at)
    return replace(state, open=(*state.open, key)), [op]


def _end_all(state: TraceState, attributes: Attributes, error: str | None, at: int) -> Step:
    """End every open span, the agent span last with the run's totals and `attributes`.

    A tool call still waiting for its result has its span started first, under its given name.
    """
    ops: list[SpanOp] = []
    for key, waiting in state.pending:
        name = f"execute_tool {waiting.name}"
        state, started = _start_at(state, key, name, waiting.attributes, waiting.at)
        ops += started
    failure: dict[str, JsonValue] = {} if error is None else {ERROR_TYPE: error}
    totals = {INPUT_TOKENS: state.tokens[0], OUTPUT_TOKENS: state.tokens[1]}
    for key in reversed(state.open):
        own: dict[str, JsonValue] = {**totals, **attributes} if key == "agent" else {}
        ops.append(EndOp(key=key, attributes={**own, **failure}, failed=error is not None, at=at))
    return replace(state, open=(), chat=None, pending=()), ops


def split(model_id: str) -> tuple[str, str]:
    """`provider:model` splits on its first `:`; an id without one is both."""
    provider, colon, name = model_id.partition(":")
    return (provider, name) if colon else (model_id, model_id)


def _tool(state: TraceState, name: str, call_id: str) -> dict[str, JsonValue]:
    call = {
        "gen_ai.tool.name": name,
        "gen_ai.tool.call.id": call_id,
        "gen_ai.tool.type": "function",
    }
    return {OPERATION: "execute_tool", **call, **state.shared}


def _message(role: Literal["user", "assistant"], content: JsonValue) -> JsonValue:
    """Return a message of the conventions' JSON schema with one text part, JSON as its text."""
    text = content if isinstance(content, str) else json_text(content)
    return {"role": role, "parts": [{"type": "text", "content": text}]}


def _user_message(state: TraceState, input: RunInput) -> JsonValue:
    """Return the run's input as a message of the conventions.

    A media part is a `blob` without its content, even for a URL, which may be signed: no payload
    or URL is recorded (ADR 0025 §7).
    """
    if isinstance(input, str):
        return _message("user", _redacted(state, input, "user"))
    parts: list[JsonValue] = [
        {"type": "text", "content": _redacted(state, part.text, "user")}
        if isinstance(part, TextPart)
        else {
            "type": "blob",
            "modality": "image" if isinstance(part, ImagePart) else "document",
            "mime_type": part.media_type,
        }
        for part in input
    ]
    return {"role": "user", "parts": parts}


class _UnredactableError(Exception):
    """The caller's `redact` raised: the content it was given is not recorded."""


def _put(attributes: dict[str, JsonValue], key: str, content: Callable[[], JsonValue]) -> None:
    """Set the content attribute `key`, or leave it out when `redact` raised (fail closed)."""
    try:
        attributes[key] = content()
    except _UnredactableError:
        pass


def _redacted(state: TraceState, value: JsonValue, where: RedactWhere) -> JsonValue:
    """`value` with each string leaf passed to the caller's `redact`, keys kept.

    An exception of `redact` becomes `_UnredactableError`, so that the attribute is left out and the
    run goes on: the caller's redaction never breaks the run it observes.
    """
    redact = state.redact
    if redact is None:
        return value

    def walk(item: JsonValue) -> JsonValue:
        if isinstance(item, str):
            try:
                return redact(item, where)
            except Exception as error:
                raise _UnredactableError from error
        if isinstance(item, list):
            return [walk(each) for each in item]
        if isinstance(item, dict):
            return {key: walk(each) for key, each in item.items()}
        return item

    return walk(value)


def _refuse(constant: str) -> JsonValue:
    raise ValueError(f"not JSON: {constant}")


def _parsed(input: str) -> JsonValue:
    """Return a tool's arguments as the value their JSON text holds, or the unparsable text."""
    try:
        value: JsonValue = json.loads(input, parse_constant=_refuse)
    except ValueError:
        return input
    return value


def code_of(output: JsonValue) -> str:
    """Return the code of a tool error `{code, message}`: codes are recorded, never messages."""
    code = output.get("code") if isinstance(output, dict) else None
    return code if isinstance(code, str) else "_OTHER"
