# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""What the handler serves and what its hooks see and return (ADR 0006, section 4; ADR 0024 §3).

A hook may be synchronous or asynchronous. A hook that returns an `HttpResponse` refuses: the
response is sent as is and nothing runs.
"""

from collections.abc import Awaitable, Callable, Mapping, Sequence
from dataclasses import dataclass
from typing import Protocol, TypeAlias, TypeVar

from lugos.core import (
    AbortSignal,
    AgentEvent,
    ApprovalRequest,
    Approvals,
    HttpRequest,
    HttpResponse,
    Interrupted,
    JsonValue,
    ModelPort,
    SavePort,
    SerializedRunState,
)

from .._domain.input import AguiRunInput

_T = TypeVar("_T")
MaybeAwaitable: TypeAlias = _T | Awaitable[_T]

Serve: TypeAlias = Callable[[HttpRequest, AbortSignal], Awaitable[HttpResponse]]
"""Serves one HTTP request: the shape of `HttpTransport.send`, read from the server side.

The signal fires when the client leaves. A streamed body is an async generator, so a server
closes it with `aclose()` when the client leaves before its end.
"""

RecordedInterrupts: TypeAlias = Mapping[str, str]
"""The `expires_at` the application recorded for each request, by `request_id`; none when absent."""


@dataclass(frozen=True, slots=True, kw_only=True)
class AguiRequestContext:
    """What `start`, `resume` and `interrupts` see: the request and its checked body."""

    request: HttpRequest
    body: AguiRunInput


@dataclass(frozen=True, slots=True, kw_only=True)
class AguiStartContext:
    """What `start` sees; `resuming` is True when a `resume` hook calls it for a resume."""

    request: HttpRequest
    body: AguiRunInput
    resuming: bool


@dataclass(frozen=True, slots=True, kw_only=True)
class AguiStart:
    """How a new run starts.

    `input` (required) becomes the run's user message; `context` goes to tools and hooks; `model`
    replaces the agent's for this run. `conversation_id` names the conversation the run loads and
    extends in the handler's `conversations` store: the application's own id, never derived from
    the client's `threadId`. `durable` makes the run durable.
    """

    input: str | None = None
    context: object = None
    model: ModelPort | None = None
    conversation_id: str | None = None
    durable: SavePort | None = None


@dataclass(frozen=True, slots=True, kw_only=True)
class AguiResume:
    """A stored run to resume, with an answer for each of its requests.

    `release` gives up the claim on the stored run. The handler calls it when `agent.run` raises,
    before answering 500, and once after the run's terminal event when no work can have happened:
    the run emitted `run.error` right after `run.started`, with only `usage` events between them,
    and the resume approves no tool call. It never calls it otherwise: a resume that approved a
    tool call keeps its claim, durable or not, since the tool may have run before the first event.
    A `release` that fails changes nothing the client sees. `durable` is the save port over the
    claimed run, which a durable run needs to resume; a resume never takes a conversation id.
    """

    resume: SerializedRunState
    approvals: Approvals
    context: object = None
    model: ModelPort | None = None
    release: Callable[[], MaybeAwaitable[None]] | None = None
    durable: SavePort | None = None


@dataclass(frozen=True, slots=True, kw_only=True)
class AguiPendingRequest:
    """A request still waiting for an answer, with its recorded expiry."""

    request: ApprovalRequest
    expires_at: str | None = None


@dataclass(frozen=True, slots=True, kw_only=True)
class AguiPending:
    """Requests still waiting for an answer: streamed as an interrupt outcome, and nothing runs.

    `run_id`, the lugos run id of the requests, goes into `RUN_STARTED`'s `metadata.lugos.runId`.
    """

    pending: Sequence[AguiPendingRequest]
    run_id: str | None = None


@dataclass(frozen=True, slots=True, kw_only=True)
class AguiUnrecorded:
    """The interrupt events of a durable run whose requests were never recorded.

    The handler records them through `interrupts`, with the request context, and streams the
    interrupt outcome; nothing runs. `run_id` is the lugos run id of the requests.
    """

    unrecorded: Sequence[Interrupted]
    run_id: str


class AguiActivity(Protocol):
    """What `activities` returns for an event: an `ACTIVITY_SNAPSHOT` to send after its frames.

    An `ActivitySnapshotEvent` is one, and so is any object with these attributes, such as the
    `A2uiActivity` of `lugos-a2ui`.
    """

    @property
    def message_id(self) -> str:
        """The activity message this snapshot describes."""
        ...

    @property
    def activity_type(self) -> str:
        """What kind of activity this is."""
        ...

    @property
    def content(self) -> Mapping[str, JsonValue]:
        """The activity's payload."""
        ...

    @property
    def replace(self) -> bool | None:
        """Whether it replaces the activity's content; None leaves the field out."""
        ...


Start: TypeAlias = Callable[[AguiStartContext], MaybeAwaitable[HttpResponse | AguiStart]]
Resume: TypeAlias = Callable[
    [AguiRequestContext], MaybeAwaitable[HttpResponse | AguiResume | AguiPending | AguiUnrecorded]
]
Interrupts: TypeAlias = Callable[
    [Sequence[Interrupted], AguiRequestContext], MaybeAwaitable[RecordedInterrupts]
]
Activities: TypeAlias = Callable[[AgentEvent], AguiActivity | None]
