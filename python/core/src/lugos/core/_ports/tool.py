# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""The tool port: a tool the model may call, its validator and what it receives with its input."""

from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from typing import Generic, TypeAlias, TypeVar

from .._domain.decision import Elicitation
from .._domain.json import UNSET, Absent, JsonSchema, JsonValue
from .._domain.tool_call import Effect
from .._domain.usage import PartialUsage
from .abort import AbortSignal

_Input = TypeVar("_Input", contravariant=True)
_Value = TypeVar("_Value", covariant=True)


@dataclass(frozen=True, slots=True, kw_only=True)
class Issue:
    """One reason a value is invalid; `path` locates it in the value, as Standard Schema does."""

    message: str
    path: tuple[str | int, ...] = ()


@dataclass(frozen=True, slots=True, kw_only=True)
class Valid(Generic[_Value]):
    """The value passed its validator, which gives it back, possibly converted."""

    value: _Value


@dataclass(frozen=True, slots=True, kw_only=True)
class Invalid:
    """The value failed its validator, for these issues."""

    issues: tuple[Issue, ...]


Validator: TypeAlias = Callable[
    [JsonValue], Valid[_Value] | Invalid | Awaitable[Valid[_Value] | Invalid]
]
"""Checks a parsed JSON value and converts it, synchronously or not; hand-written, or a wrapper of
a validation library."""


@dataclass(frozen=True, slots=True, kw_only=True)
class ToolContext:
    """What a tool receives besides its input. `context` is the caller's own value.

    `idempotency_key` is `run_id:step:index`, stable across an interrupt, a resume and a recovery:
    forward it to the service. `answer` is the user's answer, set only when a resumed, approved
    elicitation call runs, and `carry` the opaque state the tool asked with. `report_usage`, given
    to `execute` only, reports usage the tool spent, such as a subagent's model calls: the reports
    of one call are summed and charged when it settles, and a report after that is ignored.
    """

    context: object
    signal: AbortSignal
    step: int
    call_id: str
    idempotency_key: str
    answer: JsonValue | Absent = UNSET
    carry: JsonValue | Absent = UNSET
    report_usage: Callable[[PartialUsage], None] | None = None


@dataclass(frozen=True, slots=True, kw_only=True)
class Tool(Generic[_Input]):
    """A tool the model may call.

    `input_schema` is what the model sees; `validate`, when present, checks the parsed input and
    gives `execute` its value.
    `execute` returns JSON data, a `ToolError`, or an awaitable of either. `idempotent` is True when
    executing it again with the same idempotency key has no further effect. A list of tools of
    different input types is a `Sequence[Tool[Never]]`, since a tool's input type is contravariant.
    """

    name: str
    description: str
    input_schema: JsonSchema
    effect: Effect
    execute: Callable[[_Input, ToolContext], object]
    validate: Validator[_Input] | None = None
    idempotent: bool = False
    needs_approval: bool | Callable[[_Input, ToolContext], bool | Awaitable[bool]] = False
    elicitation: Callable[[_Input], Elicitation] | None = None
