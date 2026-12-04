# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""Middleware: hooks around model calls and tool calls."""

from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from typing import TypeAlias, TypeVar

from .._domain.decision import Decision
from .._domain.messages import AssistantMessage, Message
from .._domain.model_call import PreparedRequest
from .._domain.tool_call import ToolCall, ToolResult
from .._domain.usage import Usage
from .abort import AbortSignal

_T = TypeVar("_T")
_MaybeAwaitable: TypeAlias = _T | Awaitable[_T]


@dataclass(frozen=True, slots=True, kw_only=True)
class StepContext:
    """What a hook sees of the current step.

    `usage` is the run's usage so far, the sum of its `usage` events, so that a `before_model` hook
    can apply the caller's own quota or price policy. `context` is the caller's own value.
    """

    run_id: str
    step: int
    messages: tuple[Message, ...]
    usage: Usage
    context: object


@dataclass(frozen=True, slots=True, kw_only=True)
class PrepareContext(StepContext):
    """What a `prepare_model` hook sees: the step about to start, and the run's signal."""

    signal: AbortSignal


@dataclass(frozen=True, slots=True, kw_only=True)
class Middleware:
    """Hooks, each optional, synchronous or not, run in declaration order.

    The first decision other than `Proceed` short-circuits the rest.

    `prepare_model` makes no decision: each one rewrites the previous one's request, a view sent to
    the model and never stored, whose system messages must be unchanged and whose tools must be the
    agent's own (`request_invalid`).
    """

    before_model: Callable[[StepContext], _MaybeAwaitable[Decision]] | None = None
    after_model: Callable[[StepContext, AssistantMessage], _MaybeAwaitable[Decision]] | None = None
    before_tool: Callable[[StepContext, ToolCall], _MaybeAwaitable[Decision]] | None = None
    after_tool: Callable[[StepContext, ToolCall, ToolResult], _MaybeAwaitable[Decision]] | None = (
        None
    )
    prepare_model: (
        Callable[[PrepareContext, PreparedRequest], _MaybeAwaitable[PreparedRequest]] | None
    ) = None
