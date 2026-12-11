# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# lugos.ag_ui: the declarations of __all__, from pyright --createstub (FR-LANG16).

# ActivitySnapshotEvent (lugos.ag_ui._domain.events)
@dataclass(frozen=True, slots=True, kw_only=True)
class ActivitySnapshotEvent:
    """`ACTIVITY_SNAPSHOT`: a piece of interface attached to the run, such as a card."""
    TYPE: ClassVar[str] = ...
    message_id: str
    activity_type: str
    content: JsonObject
    replace: bool | None = ...

# AguiActivity (lugos.ag_ui._runtime.options)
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

# AguiApprovals (lugos.ag_ui._runtime.router)
@dataclass(frozen=True, slots=True, kw_only=True)
class AguiApprovals:
    """Who acts, who may answer, and who is assigned, for how long: the application's policy.

    - `actor` resolves the caller from the request, or returns an `HttpResponse` (for example 401)
      sent as is; it runs before any lookup. When a run interrupts, it also resolves the asker
      from the request whose execution raised the interrupts; if it returns a response or raises,
      nothing is recorded and the run ends with `interrupt_not_recorded`.
    - `can_answer` sees the answer the actor would give (`Approved` with an `input` that edits the
      tool call or an elicitation's `content`, or `Denied`), so the application decides whether
      this actor may approve, edit or deny this request. It consents only by returning exactly
      `True`; any other value refuses with 403, and raising gives 500. An elicitation answered by
      anyone but its asker gets 403 before `can_answer` is asked.
    - `assign` gives the assignees and time to live of an interrupted run's requests, from the
      interrupt events, the request that raised them and its actor. An elicitation is assigned to
      that actor alone, whatever `assign` returns.
    - `on_refusal`, optional, is awaited before each resume the router refuses before the desk: a
      record of another agent's run (404), a refusal of the resume plan (400, 403, 404, 409) or by
      `can_answer` (403). If it raises, the answer is 500 and the desk is not called. Refusals the
      desk writes, the responses of `actor` and `start` and a raising `can_answer` are not
      reported.

    Each hook may be synchronous or asynchronous.
    """
    desk: ApprovalDesk
    actor: Callable[[HttpRequest], MaybeAwaitable[str | HttpResponse]]
    can_answer: Callable[[str, ApprovalRecord, ApprovalAnswer], MaybeAwaitable[object]]
    assign: Callable[[Sequence[Interrupted], AguiAssignContext], MaybeAwaitable[RecordOptions]]
    on_refusal: Callable[[AguiRefusal], MaybeAwaitable[None]] | None = ...

# AguiAssignContext (lugos.ag_ui._runtime.router)
@dataclass(frozen=True, slots=True, kw_only=True)
class AguiAssignContext:
    """What `assign` sees besides the interrupts: the request that raised them and its actor."""
    request: HttpRequest
    actor: str
    ...

# AguiEvent (lugos.ag_ui._domain.events)
AguiEvent: TypeAlias = (RunStartedEvent | RunFinishedEvent | RunErrorEvent | StepStartedEvent | StepFinishedEvent | TextMessageStartEvent | TextMessageContentEvent | TextMessageEndEvent | ToolCallStartEvent | ToolCallArgsEvent | ToolCallEndEvent | ToolCallResultEvent | CustomEvent | ActivitySnapshotEvent)

# AguiInterrupt (lugos.ag_ui._domain.events)
@dataclass(frozen=True, slots=True, kw_only=True)
class AguiInterrupt:
    """Something a run needs from outside before it goes on; `id` is the lugos `request_id`."""
    id: str
    reason: str
    message: str | None = ...
    tool_call_id: str | None = ...
    response_schema: JsonSchema | None = ...
    expires_at: str | None = ...
    metadata: JsonObject | None = ...

# AguiMessage (lugos.ag_ui._domain.input)
@dataclass(frozen=True, slots=True, kw_only=True)
class AguiMessage:
    """A client message: a string `role`, and the whole message as sent, untrusted and unchecked."""
    role: str
    fields: Mapping[str, JsonValue]
    ...

# AguiPending (lugos.ag_ui._runtime.options)
@dataclass(frozen=True, slots=True, kw_only=True)
class AguiPending:
    """Requests still waiting for an answer: streamed as an interrupt outcome, and nothing runs.

    `run_id`, the lugos run id of the requests, goes into `RUN_STARTED`'s `metadata.lugos.runId`.
    """
    pending: Sequence[AguiPendingRequest]
    run_id: str | None = ...

# AguiPendingRequest (lugos.ag_ui._runtime.options)
@dataclass(frozen=True, slots=True, kw_only=True)
class AguiPendingRequest:
    """A request still waiting for an answer, with its recorded expiry."""
    request: ApprovalRequest
    expires_at: str | None = ...

# AguiRefusal (lugos.ag_ui._runtime.router)
@dataclass(frozen=True, slots=True, kw_only=True)
class AguiRefusal:
    """A resume the router refused before the desk, as `on_refusal` sees it.

    `run_id` is the run the records read name, when they name exactly one; `request_ids` are the
    ids the resume entries answer, in order.
    """
    status: Literal[400, 403, 404, 409]
    actor: str
    request_ids: tuple[str, ...]
    run_id: str | None = ...

# AguiRequestContext (lugos.ag_ui._runtime.options)
@dataclass(frozen=True, slots=True, kw_only=True)
class AguiRequestContext:
    """What `start`, `resume` and `interrupts` see: the request and its checked body."""
    request: HttpRequest
    body: AguiRunInput
    ...

# AguiResume (lugos.ag_ui._runtime.options)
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
    context: object = ...
    model: ModelPort | None = ...
    release: Callable[[], MaybeAwaitable[None]] | None = ...
    durable: SavePort | None = ...

# AguiResumeEntry (lugos.ag_ui._domain.input)
@dataclass(frozen=True, slots=True, kw_only=True)
class AguiResumeEntry:
    """One answer to an interrupt, as the client sent it; `payload` is `UNSET` when absent."""
    interrupt_id: str
    status: Literal["resolved", "cancelled"]
    payload: JsonValue | Absent
    fields: Mapping[str, JsonValue]
    ...

# AguiRunInput (lugos.ag_ui._domain.input)
@dataclass(frozen=True, slots=True, kw_only=True)
class AguiRunInput:
    """A `RunAgentInput` body that passed the check.

    `thread_id` and `run_id` are non-empty, every message has a string role, and `resume` holds
    well-formed entries, or is None when the body has none. `fields` is the whole body as sent:
    its other keys (`tools`, `context`, `state`, `forwardedProps`, ...) are unchecked and never
    reach the model.
    """
    thread_id: str
    run_id: str
    messages: tuple[AguiMessage, ...]
    resume: tuple[AguiResumeEntry, ...] | None
    fields: Mapping[str, JsonValue]
    ...

# AguiStart (lugos.ag_ui._runtime.options)
@dataclass(frozen=True, slots=True, kw_only=True)
class AguiStart:
    """How a new run starts.

    `input` (required) becomes the run's user message; `context` goes to tools and hooks; `model`
    replaces the agent's for this run. `conversation_id` names the conversation the run loads and
    extends in the handler's `conversations` store: the application's own id, never derived from
    the client's `threadId`. `durable` makes the run durable.
    """
    input: str | None = ...
    context: object = ...
    model: ModelPort | None = ...
    conversation_id: str | None = ...
    durable: SavePort | None = ...

# AguiStartContext (lugos.ag_ui._runtime.options)
@dataclass(frozen=True, slots=True, kw_only=True)
class AguiStartContext:
    """What `start` sees; `resuming` is True when a `resume` hook calls it for a resume."""
    request: HttpRequest
    body: AguiRunInput
    resuming: bool
    ...

# AguiUnrecorded (lugos.ag_ui._runtime.options)
@dataclass(frozen=True, slots=True, kw_only=True)
class AguiUnrecorded:
    """The interrupt events of a durable run whose requests were never recorded.

    The handler records them through `interrupts`, with the request context, and streams the
    interrupt outcome; nothing runs. `run_id` is the lugos run id of the requests.
    """
    unrecorded: Sequence[Interrupted]
    run_id: str
    ...

# AsgiApp (lugos.ag_ui._runtime.asgi)
AsgiApp: TypeAlias = Callable[[Mapping[str, object], Callable[[], Awaitable[Mapping[str, object]]], Callable[[MutableMapping[str, object]], Awaitable[None]]], Awaitable[None],]

# CustomEvent (lugos.ag_ui._domain.events)
@dataclass(frozen=True, slots=True, kw_only=True)
class CustomEvent:
    """`CUSTOM`: an application's own event; lugos sends `lugos.usage` and `lugos.discarded`."""
    TYPE: ClassVar[str] = ...
    name: str
    value: JsonValue

# RecordedInterrupts (lugos.ag_ui._runtime.options)
RecordedInterrupts: TypeAlias = Mapping[str, str]

# RunErrorEvent (lugos.ag_ui._domain.events)
@dataclass(frozen=True, slots=True, kw_only=True)
class RunErrorEvent:
    """`RUN_ERROR`: a run that failed, with a message for a person and an optional code."""
    TYPE: ClassVar[str] = ...
    message: str
    code: str | None = ...
    usage: tuple[TokenUsage, ...] | None = ...

# RunFinishedEvent (lugos.ag_ui._domain.events)
@dataclass(frozen=True, slots=True, kw_only=True)
class RunFinishedEvent:
    """`RUN_FINISHED`: a run that did not fail; `result` is absent (`UNSET`) or any JSON value."""
    TYPE: ClassVar[str] = ...
    thread_id: str
    run_id: str
    outcome: RunFinishedOutcome | None = ...
    result: JsonValue | Absent = ...
    usage: tuple[TokenUsage, ...] | None = ...
    metadata: JsonObject | None = ...

# RunFinishedOutcome (lugos.ag_ui._domain.events)
@dataclass(frozen=True, slots=True, kw_only=True)
class RunFinishedOutcome:
    """Why a run ended: `success`, `cancelled`, or `interrupt` with the interrupts it waits on."""
    type: Literal["success", "interrupt", "cancelled"]
    interrupts: tuple[AguiInterrupt, ...] | None = ...

# RunStartedEvent (lugos.ag_ui._domain.events)
@dataclass(frozen=True, slots=True, kw_only=True)
class RunStartedEvent:
    """`RUN_STARTED`: the client's thread and run ids, and the protocol version."""
    TYPE: ClassVar[str] = ...
    thread_id: str
    run_id: str
    protocol_version: str | None = ...
    metadata: JsonObject | None = ...

# Serve (lugos.ag_ui._runtime.options)
Serve: TypeAlias = Callable[[HttpRequest, AbortSignal], Awaitable[HttpResponse]]

# StepFinishedEvent (lugos.ag_ui._domain.events)
@dataclass(frozen=True, slots=True, kw_only=True)
class StepFinishedEvent:
    """`STEP_FINISHED`: the step of that name ended."""
    TYPE: ClassVar[str] = ...
    step_name: str

# StepStartedEvent (lugos.ag_ui._domain.events)
@dataclass(frozen=True, slots=True, kw_only=True)
class StepStartedEvent:
    """`STEP_STARTED`: a step began; lugos names it `step-<n>`."""
    TYPE: ClassVar[str] = ...
    step_name: str

# TextMessageContentEvent (lugos.ag_ui._domain.events)
@dataclass(frozen=True, slots=True, kw_only=True)
class TextMessageContentEvent:
    """`TEXT_MESSAGE_CONTENT`: a piece of the open message's text."""
    TYPE: ClassVar[str] = ...
    message_id: str
    delta: str

# TextMessageEndEvent (lugos.ag_ui._domain.events)
@dataclass(frozen=True, slots=True, kw_only=True)
class TextMessageEndEvent:
    """`TEXT_MESSAGE_END`: the message closes."""
    TYPE: ClassVar[str] = ...
    message_id: str

# TextMessageStartEvent (lugos.ag_ui._domain.events)
@dataclass(frozen=True, slots=True, kw_only=True)
class TextMessageStartEvent:
    """`TEXT_MESSAGE_START`: a streamed text message opens."""
    TYPE: ClassVar[str] = ...
    message_id: str
    role: str | None = ...

# TokenUsage (lugos.ag_ui._domain.events)
@dataclass(frozen=True, slots=True, kw_only=True)
class TokenUsage:
    """The token counts of a run, which AG-UI lists per provider and model."""
    input_tokens: int
    output_tokens: int
    ...

# ToolCallArgsEvent (lugos.ag_ui._domain.events)
@dataclass(frozen=True, slots=True, kw_only=True)
class ToolCallArgsEvent:
    """`TOOL_CALL_ARGS`: the tool call's input text."""
    TYPE: ClassVar[str] = ...
    tool_call_id: str
    delta: str

# ToolCallEndEvent (lugos.ag_ui._domain.events)
@dataclass(frozen=True, slots=True, kw_only=True)
class ToolCallEndEvent:
    """`TOOL_CALL_END`: the tool call's input is complete."""
    TYPE: ClassVar[str] = ...
    tool_call_id: str

# ToolCallResultEvent (lugos.ag_ui._domain.events)
@dataclass(frozen=True, slots=True, kw_only=True)
class ToolCallResultEvent:
    """`TOOL_CALL_RESULT`: the JSON text of what the model receives for the tool call."""
    TYPE: ClassVar[str] = ...
    message_id: str
    tool_call_id: str
    content: str
    role: Literal["tool"] | None = ...

# ToolCallStartEvent (lugos.ag_ui._domain.events)
@dataclass(frozen=True, slots=True, kw_only=True)
class ToolCallStartEvent:
    """`TOOL_CALL_START`: a tool call, under the text message of its reply when there is one."""
    TYPE: ClassVar[str] = ...
    tool_call_id: str
    tool_call_name: str
    parent_message_id: str | None = ...

# agui_event_to_json (lugos.ag_ui._domain.events)
def agui_event_to_json(event: AguiEvent) -> dict[str, JsonValue]:
    """Return the event's AG-UI JSON form: `type` first, absent fields left out."""
    ...

# agui_events (lugos.ag_ui._domain.mapping)
def agui_events(*, events: Iterable[AgentEvent], thread_id: str, run_id: str, interrupts: Recorded | None = ...) -> list[AguiEvent]:
    """Map a run's events to AG-UI events, with the client's `thread_id` and `run_id`.

    The lugos run id travels only in `RUN_STARTED`'s `metadata.lugos.runId`. `interrupts` gives
    the `expires_at` the application recorded for each request of an interrupted run. Run state,
    decision reasons and feedback, instructions and error messages are never part of the result.
    """
    ...

# agui_handler (lugos.ag_ui._runtime.handler)
def agui_handler(*, agent: RunnableAgent, start: Start, resume: Resume | None = ..., interrupts: Interrupts | None = ..., activities: Activities | None = ..., conversations: ConversationStore | None = ...) -> Serve:
    """Serve `agent` over AG-UI: a request whose body is a `RunAgentInput` gets the run's events.

    A content type other than `application/json` gets 415; an invalid body gets 400; a hook's
    `HttpResponse` is sent as is; a hook that raises gets 500 with a generic text; otherwise the
    response streams the run's AG-UI events as SSE frames.

    - `start` decides whether and how a new run starts.
    - `resume` handles a body with `resume` entries; without it, such a body gets 400. It gives
      the run to resume, the requests still pending, or the unrecorded interrupt events.
    - `interrupts` records the requests of an interrupted run, with the request context of the
      AG-UI run that raised them, and returns their `expires_at`; without it, or when it fails,
      the run ends with `RUN_ERROR` `interrupt_not_recorded`.
    - `activities` turns an event into an `ACTIVITY_SNAPSHOT`, or into nothing.
    - `conversations` holds the conversations: a new run whose `start` gives a `conversation_id`
      loads and extends it; a resume extends the conversation of the run it resumes.

    A new run stops when the request's signal fires or the body is closed. A resumed run is
    detached: it runs to its end whatever the client does, since an approved tool must not be
    left half done once its run was claimed.
    """
    ...

# agui_router (lugos.ag_ui._runtime.router)
def agui_router(*, agents: Mapping[str, RunnableAgent], start: Start, approvals: AguiApprovals | None = ..., activities: Activities | None = ..., conversations: ConversationStore | None = ..., prefix: str = ...) -> Serve:
    """Serve each agent over AG-UI at `POST {prefix}/agents/{name}/runs`, and the queue.

    A body with `resume` entries resumes a run; an unknown name gets 404 `Unknown agent.`. With
    `approvals`, `GET {prefix}/approvals` gives the actor's pending requests as JSON. Any other
    path or method gets 404 `Not found.`. Every agent is served by `agui_handler` with `start`,
    `activities` and `conversations`. The router keeps no state of its own and makes no network
    call: the approval store is the caller's adapter. Raises `LugosConfigError` for a missing
    approvals hook, an `on_refusal` that is not callable or two agents with the same name.
    """
    ...

# asgi_app (lugos.ag_ui._runtime.asgi)
def asgi_app(serve: Serve, *, max_body: int | None = ...) -> AsgiApp:
    """Return an ASGI 3 application that serves every HTTP request with `serve`.

    It reads the request body across `http.request` messages, routes on the path below
    `root_path` (so that `app.mount("/lugos", asgi_app(router))` works), and streams the response
    with `more_body`. When the client leaves (`http.disconnect`, or a `send` that fails), it fires
    the request's signal and closes the response body, so that a new run stops and a resumed run
    goes on with its frames dropped. It answers lifespan startup and shutdown, and closes a
    websocket; any other scope type gets nothing.

    `max_body` is the largest request body accepted, in bytes: a larger one gets 413 and never
    reaches `serve`. A larger `content-length` is refused before the body is read; otherwise
    reading stops at the first chunk past the limit. Without it lugos sets no limit, and the
    body is buffered whole before any hook runs. Raises `LugosConfigError` unless it is a
    positive integer.
    """
    ...
