# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# lugos.core: the declarations of __all__, from pyright --createstub (FR-LANG16).

# MEDIA_TOKENS (lugos.core._domain.budget)
MEDIA_TOKENS = ...

# UNSET (lugos.core._domain.json)
UNSET: Final = ...

# AbortController (lugos.core._ports.abort)
class AbortController:
    """Owns one `AbortSignal` and fires it with `abort()`."""
    def __init__(self) -> None:
        """Make the controller and its unfired signal."""
        ...
    
    @property
    def signal(self) -> AbortSignal:
        """The signal this controller fires."""
        ...
    
    def abort(self, reason: BaseException | None = ...) -> None:
        """Fire the signal with `reason`, by default an `AbortError`; later aborts do nothing."""
        ...

# AbortError (lugos.core._ports.abort)
class AbortError(Exception):
    """The reason of an abort that gives none."""
    def __init__(self, message: str = ...) -> None:
        """Keep the message."""
        ...

# AbortSignal (lugos.core._ports.abort)
class AbortSignal:
    """Fired at most once, by its `AbortController`. Read `aborted`, or await `wait()`."""
    def __init__(self) -> None:
        """Start unfired; only an `AbortController` fires it."""
        ...
    
    @property
    def aborted(self) -> bool:
        """Whether the signal has fired."""
        ...
    
    @property
    def reason(self) -> BaseException | None:
        """The reason given to `abort()`, or None while the signal has not fired."""
        ...
    
    def throw_if_aborted(self) -> None:
        """Raise the reason itself, unwrapped, once the signal has fired."""
        ...
    
    async def wait(self) -> None:
        """Return once the signal has fired."""
        ...
    
    @staticmethod
    def any(signals: Iterable[AbortSignal]) -> AbortSignal:
        """Return a signal that fires, with the same reason, as soon as one of `signals` fires."""
        ...

# Absent (lugos.core._domain.json)
Absent: TypeAlias = Literal[Unset.UNSET]

# Agent (lugos.core._runtime.agent)
class Agent:
    """An immutable agent definition, made by `define_agent`. It holds no run state."""
    def __init__(self, name: str, instructions: str | None, model: ModelPort, loop: tuple[tuple[Tool[Never], ...], int, tuple[Middleware, ...], Validator[JsonValue] | None], setup: Setup, clock: Clock, ids: IdGen) -> None:
        """Keep the checked configuration; use `define_agent`."""
        ...
    
    def run(self, input: str | Sequence[ContentPart] | None = ..., *, context: object = ..., signal: AbortSignal | None = ..., model: ModelPort | None = ..., resume: SerializedRunState | None = ..., approvals: Approvals | None = ..., conversation: Conversation | None = ..., durable: SavePort | None = ...) -> RunHandle:
        """Start a run on `input`; nothing happens until its handle is iterated or awaited.

        `input` is a text or the parts of the user message; a faulty part raises
        `LugosConfigError` naming its index and rule.
        `context` is the caller's own value, given to tools and hooks. `signal` aborts the run.
        `model` replaces the agent's model for this run only; it must have the same `id`.
        """
        ...

# AgentEvent (lugos.core._domain.events)
AgentEvent: TypeAlias = (RunStarted | StepStarted | TextDelta | ObjectDelta | ToolCalled | ToolResultReported | DecisionMade | Interrupted | UsageReported | RunFinished | RunFailed)

# ApprovalAction (lugos.core._ports.approval_store)
ApprovalAction: TypeAlias = Literal["accept", "decline", "cancel"]

# ApprovalAnswer (lugos.core._domain.decision)
ApprovalAnswer: TypeAlias = Approved | Denied

# ApprovalNeeded (lugos.core._domain.outcomes)
@dataclass(frozen=True, slots=True, kw_only=True)
class ApprovalNeeded:
    """The tool call waits for an approval, or for the user's answer to `elicitation`.

    `carry` is the opaque state the tool gave with its question: absent (`UNSET`) or any JSON value.
    """
    request_id: str
    effect: Effect
    elicitation: Elicitation | None = ...
    carry: JsonValue | Absent = ...
    usage: PartialUsage | None = ...

# ApprovalRecord (lugos.core._ports.approval_store)
@dataclass(frozen=True, slots=True, kw_only=True)
class ApprovalRecord:
    """One approval request and its answer. Times are milliseconds from the run's clock.

    The tool call fields are None for a middleware interrupt, which has no tool call. `input`,
    `edited_input` and `content` are absent (`UNSET`) or any JSON value, `None` included. `reason`
    is the answer's; `request_reason` is the request's own. The store bumps `version` per answer.
    """
    request_id: str
    run_id: str
    assignees: tuple[str, ...]
    created_at: int
    expires_at: int
    status: ApprovalStatus
    version: int
    call_id: str | None = ...
    tool_name: str | None = ...
    input: JsonValue | Absent = ...
    effect: Effect | None = ...
    answered_by: str | None = ...
    answered_at: int | None = ...
    reason: str | None = ...
    request_reason: str | None = ...
    edited_input: JsonValue | Absent = ...
    elicitation: Elicitation | None = ...
    content: JsonValue | Absent = ...
    action: ApprovalAction | None = ...
    outcome_unknown: OutcomeUnknown | None = ...

# ApprovalRequest (lugos.core._domain.decision)
@dataclass(frozen=True, slots=True, kw_only=True)
class ApprovalRequest:
    """A request for an outside answer, answered by `request_id` when the run resumes.

    A request about a tool call carries the tool's `effect`; an `elicitation` asks the user a
    question instead of an approval. `carry` is a returned ask's opaque state (absent, `UNSET`, or
    any JSON value, `None` included); `outcome_unknown` is set when the tool call may have run.
    """
    request_id: str
    reason: str
    call: ToolCall | None = ...
    effect: Effect | None = ...
    elicitation: Elicitation | None = ...
    carry: JsonValue | Absent = ...
    outcome_unknown: OutcomeUnknown | None = ...

# ApprovalStatus (lugos.core._ports.approval_store)
ApprovalStatus: TypeAlias = Literal["pending", "approved", "edited", "denied", "expired"]

# ApprovalStore (lugos.core._ports.approval_store)
class ApprovalStore(Protocol):
    """Persists approval requests and the latest state of their runs, implemented by an adapter.

    Conflicts are values, never exceptions. `save_run` stores a new latest state with a new
    version, unclaimed. `claim_run` claims the run when `version` is current and unclaimed, else
    gives `conflict`; None for an unknown run. `put` gives `conflict` when the `request_id` exists,
    and never overwrites it. `answer` applies `update` and increments the version when `version` is
    current; None for an unknown `request_id`. `pending_for` lists stored `pending` records, by
    `created_at`, for one assignee or all.
    """
    async def save_run(self, run_id: str, state: SerializedRunState) -> None:
        """Store a new latest state of the run."""
        ...
    
    async def load_run(self, run_id: str) -> StoredRun | None:
        """Return the run's latest state, or None."""
        ...
    
    async def claim_run(self, run_id: str, version: int) -> RunClaim | None:
        """Claim the run for a resume."""
        ...
    
    async def put(self, record: ApprovalRecord) -> ApprovalWrite:
        """Store a new record."""
        ...
    
    async def get(self, request_id: str) -> ApprovalRecord | None:
        """Return the record of `request_id`, or None."""
        ...
    
    async def answer(self, request_id: str, version: int, update: ApprovalUpdate) -> ApprovalWrite | None:
        """Apply an answer at `version`."""
        ...
    
    async def pending_for(self, assignee: str | None = ...) -> Sequence[ApprovalRecord]:
        """List the pending records, for one assignee or all."""
        ...
    
    async def for_run(self, run_id: str) -> Sequence[ApprovalRecord]:
        """List the records of one run."""
        ...

# ApprovalUpdate (lugos.core._ports.approval_store)
@dataclass(frozen=True, slots=True, kw_only=True)
class ApprovalUpdate:
    """The answer fields an `answer` writes."""
    status: ApprovalStatus
    answered_by: str | None = ...
    answered_at: int | None = ...
    reason: str | None = ...
    edited_input: JsonValue | Absent = ...
    content: JsonValue | Absent = ...
    action: ApprovalAction | None = ...

# ApprovalWrite (lugos.core._ports.approval_store)
@dataclass(frozen=True, slots=True, kw_only=True)
class ApprovalWrite:
    """The outcome of `put` or `answer`: `conflict` carries the record the store holds."""
    kind: Literal["ok", "conflict"]
    record: ApprovalRecord
    ...

# Approvals (lugos.core._domain.decision)
Approvals: TypeAlias = Mapping[str, ApprovalAnswer]

# Approved (lugos.core._domain.decision)
@tag("answer", "approved")
@dataclass(frozen=True, slots=True, kw_only=True)
class Approved:
    """An approval: an edited `input` for the tool call, or an elicitation's `content`, if any."""
    input: JsonValue | Absent = ...
    content: JsonValue | Absent = ...

# AssistantMessage (lugos.core._domain.messages)
@tag("role", "assistant")
@dataclass(frozen=True, slots=True, kw_only=True)
class AssistantMessage:
    """A model's reply: provider data first, then its text and its tool calls."""
    content: tuple[ProviderDataPart | TextPart | ToolCall, ...]
    ...

# Attached (lugos.core._domain.outcomes)
@tag("type", "attached")
@dataclass(frozen=True, slots=True, kw_only=True)
class Attached:
    """The tool returned tool content: its JSON `value` and its parts, already checked."""
    value: JsonValue
    content: tuple[ContentPart, ...]
    usage: PartialUsage | None = ...

# Budget (lugos.core._domain.budget)
@dataclass(frozen=True, slots=True, kw_only=True)
class Budget:
    """The limits of a run.

    Token limits are totals for the whole run, checked before each model call against the counted
    usage. lugos computes no money: a cost cap is a `beforeModel` hook. `media_tokens` is what the
    input bound counts for each image or file part (default `MEDIA_TOKENS`): an estimate, since an
    image can cost more and a long PDF much more.
    """
    max_steps: int
    max_input_tokens: int | None = ...
    max_output_tokens: int | None = ...
    media_tokens: int | None = ...

# CheckpointPoint (lugos.core._domain.run_state)
CheckpointPoint: TypeAlias = Literal["created", "model", "reply"]

# Clock (lugos.core._ports.clock)
class Clock(Protocol):
    """The source of time."""
    def now(self) -> int:
        """Return milliseconds since the Unix epoch."""
        ...

# Coded (lugos.core._domain.outcomes)
@tag("type", "coded")
@dataclass(frozen=True, slots=True, kw_only=True)
class Coded:
    """The tool returned a coded tool error."""
    code: ToolErrorCode
    message: str
    usage: PartialUsage | None = ...

# ContentPart (lugos.core._domain.content)
ContentPart: TypeAlias = TextPart | ImagePart | FilePart

# Conversation (lugos.core._runtime.agent)
@dataclass(frozen=True, slots=True, kw_only=True)
class Conversation:
    """The conversation a run belongs to.

    A new run loads the last `last` exchanges (10 by default) of conversation `id` and appends its
    own exchange when it ends with `end`. A resume takes the store only: it never loads, and
    appends under the id its state carries.
    """
    store: ConversationStore
    id: str | None = ...
    last: int | None = ...

# ConversationExchange (lugos.core._domain.run_state)
@dataclass(frozen=True, slots=True, kw_only=True)
class ConversationExchange:
    """One finished run of a conversation: its input, a text or parts, and its decided output."""
    run_id: str
    input: RunInput
    output: JsonValue
    ...

# ConversationRef (lugos.core._domain.run_state)
@dataclass(frozen=True, slots=True, kw_only=True)
class ConversationRef:
    """The conversation a run belongs to, and the run's input, appended when it ends."""
    id: str
    input: RunInput
    ...

# ConversationStore (lugos.core._ports.conversation_store)
class ConversationStore(Protocol):
    """Stores conversations as exchanges, so that a loaded history starts with a user message.

    `load` returns the last `last` exchanges in append order, none for an unknown id; ids are
    isolated from one another, and one `append` stores its exchange whole or not at all. An
    `append` whose `exchange.run_id` the conversation already holds stores nothing and returns, so
    that an append repeated after a crash keeps one exchange per run (ADR 0008, section 6).
    """
    async def load(self, conversation_id: str, last: int) -> Sequence[ConversationExchange]:
        """Return the conversation's last `last` exchanges, in append order."""
        ...
    
    async def append(self, conversation_id: str, exchange: ConversationExchange) -> None:
        """Append one exchange, unless the conversation holds its run already."""
        ...

# Decision (lugos.core._domain.decision)
Decision: TypeAlias = Proceed | Deny | Guide | Interrupt

# DecisionMade (lugos.core._domain.events)
@tag("type", "decision")
@dataclass(frozen=True, slots=True, kw_only=True)
class DecisionMade:
    """`decision`: a hook decided something other than to proceed."""
    hook: HookName
    decision: Decision
    ...

# Denied (lugos.core._domain.decision)
@tag("answer", "denied")
@dataclass(frozen=True, slots=True, kw_only=True)
class Denied:
    """A denial, with a `reason` sent back to the model, or an elicitation's MCP `action`."""
    reason: str | None = ...
    action: Literal["decline", "cancel"] | None = ...

# Deny (lugos.core._domain.decision)
@tag("kind", "deny")
@dataclass(frozen=True, slots=True, kw_only=True)
class Deny:
    """The hook refuses, with a reason."""
    reason: str
    ...

# Effect (lugos.core._domain.tool_call)
Effect: TypeAlias = Literal["read", "write", "external"]

# Elicitation (lugos.core._domain.decision)
@dataclass(frozen=True, slots=True, kw_only=True)
class Elicitation:
    """What a tool asks the user, with MCP's field names; lugos does not read `requested_schema`."""
    message: str
    requested_schema: JsonSchema
    ...

# EmbeddingPort (lugos.core._ports.embedding)
class EmbeddingPort(Protocol):
    """An embedding model, implemented by an adapter."""
    @property
    def id(self) -> str:
        """`provider:model`."""
        ...
    
    async def embed(self, request: EmbeddingRequest, signal: AbortSignal) -> EmbeddingResponse:
        """Embed the request's values; once `signal` fires, raise its reason, unwrapped."""
        ...

# EmbeddingRequest (lugos.core._ports.embedding)
@dataclass(frozen=True, slots=True, kw_only=True)
class EmbeddingRequest:
    """The values to embed, in order, and the dimension asked for, if any."""
    values: tuple[str, ...]
    dimensions: int | None = ...

# EmbeddingResponse (lugos.core._ports.embedding)
@dataclass(frozen=True, slots=True, kw_only=True)
class EmbeddingResponse:
    """One embedding per value, in input order; `usage` holds `input_tokens` when reported."""
    embeddings: tuple[tuple[float, ...], ...]
    usage: ReportedUsage | None = ...

# ErrorEnd (lugos.core._domain.outcomes)
@dataclass(frozen=True, slots=True, kw_only=True)
class ErrorEnd:
    """A run that failed, with its error."""
    error: SerializableError
    ...

# ErrorPart (lugos.core._domain.model_call)
@tag("type", "error")
@dataclass(frozen=True, slots=True, kw_only=True)
class ErrorPart:
    """A failed stream: `error` is what the adapter met (JSON data or an exception).

    `request_sent` is False when the request never left, None when the adapter does not say.
    """
    error: JsonValue | BaseException
    request_sent: bool | None = ...

# FilePart (lugos.core._domain.content)
@exactly_one("data", "url")
@tag("type", "file")
@dataclass(frozen=True, slots=True, kw_only=True)
class FilePart:
    """A PDF, inline or by URL as an image part is, with an optional `filename`."""
    media_type: Literal["application/pdf"]
    filename: str | None = ...
    data: str | None = ...
    url: str | None = ...

# Filter (lugos.core._domain.filter)
Filter: TypeAlias = Sequence[FilterClause]

# FilterClause (lugos.core._domain.filter)
FilterClause: TypeAlias = Mapping[str, str | int | float | bool | None]

# FinishPart (lugos.core._domain.model_call)
@tag("type", "finish")
@dataclass(frozen=True, slots=True, kw_only=True)
class FinishPart:
    """The end of a completed stream, with the usage the provider reported, if any."""
    finish_reason: FinishReason
    usage: ReportedUsage | None = ...

# FinishReason (lugos.core._domain.model_call)
@dataclass(frozen=True, slots=True, kw_only=True)
class FinishReason:
    """Why a model stream finished, unified across providers, with the provider's own word."""
    unified: UnifiedFinishReason
    raw: str | None = ...

# Guide (lugos.core._domain.decision)
@tag("kind", "guide")
@dataclass(frozen=True, slots=True, kw_only=True)
class Guide:
    """The hook sends feedback to the model instead."""
    feedback: str
    ...

# HookName (lugos.core._domain.decision)
HookName: TypeAlias = Literal["beforeModel", "afterModel", "beforeTool", "afterTool"]

# HttpRequest (lugos.core._ports.http)
@dataclass(frozen=True, slots=True, kw_only=True, repr=False)
class HttpRequest:
    """One HTTP request. Header names compare without case; the body is bytes, empty by default.

    Its repr shows secret header values, the URL's userinfo and its key parameters' values as
    `[REDACTED]`; the fields themselves keep what the caller gave.
    """
    url: str
    method: str = ...
    headers: Mapping[str, str] = ...
    body: bytes = ...
    def __repr__(self) -> str:
        ...

# HttpResponse (lugos.core._ports.http)
@dataclass(frozen=True, slots=True, kw_only=True)
class HttpResponse:
    """One HTTP response: the status, the headers, and the body as it streams in."""
    status: int
    headers: Mapping[str, str]
    body: AsyncIterator[bytes]
    ...

# HttpTransport (lugos.core._ports.http)
class HttpTransport(Protocol):
    """Sends HTTP requests, implemented by an adapter. Nothing else in lugos opens a connection."""
    async def send(self, request: HttpRequest, signal: AbortSignal) -> HttpResponse:
        """Send `request`; once `signal` fires, raise its reason, unwrapped."""
        ...

# IdGen (lugos.core._ports.clock)
class IdGen(Protocol):
    """The source of ids: runs, messages and approval requests."""
    def next(self) -> str:
        """Return a new id."""
        ...

# ImagePart (lugos.core._domain.content)
@exactly_one("data", "url")
@tag("type", "image")
@dataclass(frozen=True, slots=True, kw_only=True)
class ImagePart:
    """An image, inline as padded base64 `data` or by an absolute `https:` `url`.

    The provider fetches the URL; lugos never does. It holds exactly one of `data` and `url`.
    Untrusted content, like every user and tool part.
    """
    media_type: Literal["image/png", "image/jpeg", "image/gif", "image/webp"]
    data: str | None = ...
    url: str | None = ...

# Interrupt (lugos.core._domain.decision)
@tag("kind", "interrupt")
@dataclass(frozen=True, slots=True, kw_only=True)
class Interrupt:
    """The hook asks for an outside answer; the runtime makes it an `ApprovalRequest`."""
    reason: str
    ...

# Interrupted (lugos.core._domain.events)
@tag("type", "interrupt")
@dataclass(frozen=True, slots=True, kw_only=True)
class Interrupted:
    """`interrupt`: the run waits for an outside answer; `state` is what it resumes from."""
    request: ApprovalRequest
    state: SerializedRunState
    ...

# Invalid (lugos.core._ports.tool)
@dataclass(frozen=True, slots=True, kw_only=True)
class Invalid:
    """The value failed its validator, for these issues."""
    issues: tuple[Issue, ...]
    ...

# InvalidInput (lugos.core._domain.outcomes)
@dataclass(frozen=True, slots=True, kw_only=True)
class InvalidInput:
    """The tool call's input failed the tool's validation, with these issues."""
    issues: tuple[str, ...]
    usage: PartialUsage | None = ...

# Issue (lugos.core._ports.tool)
@dataclass(frozen=True, slots=True, kw_only=True)
class Issue:
    """One reason a value is invalid; `path` locates it in the value, as Standard Schema does."""
    message: str
    path: tuple[str | int, ...] = ...

# JournalEntry (lugos.core._domain.outcomes)
@dataclass(frozen=True, slots=True, kw_only=True)
class JournalEntry:
    """A journal entry of a `write` or `external` tool call, by idempotency key.

    `attempt` is the request id of the approved unknown-outcome request that allowed this attempt;
    `outcome` is None while the tool call's outcome is unknown.
    """
    key: str
    attempt: str | None = ...
    outcome: JournaledOutcome | None = ...

# JournaledOutcome (lugos.core._domain.outcomes)
JournaledOutcome: TypeAlias = Returned | Attached | Coded | Threw

# JsonFormat (lugos.core._domain.model_call)
@tag("type", "json")
@dataclass(frozen=True, slots=True, kw_only=True)
class JsonFormat:
    """The reply is JSON matching `schema`."""
    schema: JsonSchema
    ...

# JsonSchema (lugos.core._domain.json)
JsonSchema: TypeAlias = dict[str, JsonValue]

# JsonValue (lugos.core._domain.json)
JsonValue: TypeAlias = dict[str, "JsonValue"] | list["JsonValue"] | str | int | float | bool | None

# Lease (lugos.core._ports.run_store)
@dataclass(frozen=True, slots=True, kw_only=True)
class Lease:
    """The right to execute a run and write its record; it has expired once `expires_at <= now`."""
    owner: str
    expires_at: int
    ...

# LugosConfigError (lugos.core._domain.errors)
class LugosConfigError(LugosError):
    """A configuration or programming mistake, raised by `define_agent` and by value objects."""
    def __init__(self, message: str) -> None:
        """Raise with the code `config_invalid`."""
        ...

# LugosError (lugos.core._domain.errors)
class LugosError(Exception):
    """The base of every error lugos raises. `code` is stable and safe to branch on."""
    def __init__(self, code: str, message: str) -> None:
        """Keep the code beside the message."""
        ...

# Message (lugos.core._domain.messages)
Message: TypeAlias = SystemMessage | UserMessage | AssistantMessage | ToolMessage

# MessagePart (lugos.core._domain.messages)
MessagePart: TypeAlias = ContentPart | ProviderDataPart | ToolCall | ToolResult

# Middleware (lugos.core._ports.middleware)
@dataclass(frozen=True, slots=True, kw_only=True)
class Middleware:
    """Hooks, each optional, synchronous or not, run in declaration order.

    The first decision other than `Proceed` short-circuits the rest.

    `prepare_model` makes no decision: each one rewrites the previous one's request, a view sent to
    the model and never stored, whose system messages must be unchanged and whose tools must be the
    agent's own (`request_invalid`).
    """
    before_model: Callable[[StepContext], _MaybeAwaitable[Decision]] | None = ...
    after_model: Callable[[StepContext, AssistantMessage], _MaybeAwaitable[Decision]] | None = ...
    before_tool: Callable[[StepContext, ToolCall], _MaybeAwaitable[Decision]] | None = ...
    after_tool: Callable[[StepContext, ToolCall, ToolResult], _MaybeAwaitable[Decision]] | None = ...
    prepare_model: (Callable[[PrepareContext, PreparedRequest], _MaybeAwaitable[PreparedRequest]] | None) = ...

# ModelPort (lugos.core._ports.model)
class ModelPort(Protocol):
    """A chat model, implemented by an adapter. `stream` always streams.

    Once `signal` fires, iteration raises `signal.reason`, unwrapped, and no further part follows.
    The signal is an argument rather than a field of the request, so that a request stays data.
    """
    @property
    def id(self) -> str:
        """`provider:model`: names the model in the caller's own policies."""
        ...
    
    def stream(self, request: ModelRequest, signal: AbortSignal) -> AsyncIterator[ModelStreamPart]:
        """Stream the reply to one model call."""
        ...

# ModelRequest (lugos.core._domain.model_call)
@dataclass(frozen=True, slots=True, kw_only=True)
class ModelRequest:
    """What one model call sends to a `ModelPort`."""
    messages: tuple[Message, ...]
    tools: tuple[ToolSpec, ...] = ...
    tool_choice: ToolChoice = ...
    response_format: ResponseFormat = ...
    max_output_tokens: int | None = ...
    temperature: float | None = ...
    seed: int | None = ...

# ModelStreamPart (lugos.core._domain.model_call)
ModelStreamPart: TypeAlias = ProviderDataPart | TextDeltaPart | ToolCall | FinishPart | ErrorPart

# NamedTool (lugos.core._domain.model_call)
@tag("type", "tool")
@dataclass(frozen=True, slots=True, kw_only=True)
class NamedTool:
    """A tool choice that makes the model call the tool `name`."""
    name: str
    ...

# ObjectDelta (lugos.core._domain.events)
@tag("type", "object.delta")
@dataclass(frozen=True, slots=True, kw_only=True)
class ObjectDelta:
    """`object.delta`: the partial value of a structured answer being streamed."""
    message_id: str
    partial: JsonValue
    ...

# OutcomeUnknown (lugos.core._domain.decision)
@dataclass(frozen=True, slots=True, kw_only=True)
class OutcomeUnknown:
    """Marks a tool call that may have run, by its idempotency key."""
    key: str
    ...

# OutputSchema (lugos.core._runtime.agent)
@dataclass(frozen=True, slots=True, kw_only=True)
class OutputSchema:
    """The schema of a structured answer: the JSON Schema the model sees, and its validator.

    The validator gets the parsed answer and gives the run's output, which must be JSON data.
    """
    schema: JsonSchema
    validate: Validator[JsonValue]
    ...

# PartialUsage (lugos.core._domain.usage)
@dataclass(frozen=True, slots=True, kw_only=True)
class PartialUsage:
    """Usage a tool reported, summed over one tool call: any count may be missing (None).

    `estimated` is True when a report was estimated, and None otherwise.
    """
    input_tokens: int | None = ...
    output_tokens: int | None = ...
    cached_input_tokens: int | None = ...
    cache_write_input_tokens: int | None = ...
    reasoning_tokens: int | None = ...
    estimated: bool | None = ...

# PrepareContext (lugos.core._ports.middleware)
@dataclass(frozen=True, slots=True, kw_only=True)
class PrepareContext(StepContext):
    """What a `prepare_model` hook sees: the step about to start, and the run's signal."""
    signal: AbortSignal
    ...

# PreparedRequest (lugos.core._domain.model_call)
@dataclass(frozen=True, slots=True, kw_only=True)
class PreparedRequest:
    """The part of a model request that a `prepareModel` hook may rewrite."""
    messages: tuple[Message, ...]
    tools: tuple[ToolSpec, ...]
    ...

# Proceed (lugos.core._domain.decision)
@tag("kind", "proceed")
@dataclass(frozen=True, slots=True, kw_only=True)
class Proceed:
    """The hook lets the run go on."""
    ...

# ProviderDataPart (lugos.core._domain.messages)
@tag("type", "provider-data")
@dataclass(frozen=True, slots=True, kw_only=True)
class ProviderDataPart:
    """State a model returned for its next model call, from the adapter `source`; never read."""
    source: str
    data: JsonValue
    ...

# ReportedUsage (lugos.core._domain.usage)
@dataclass(frozen=True, slots=True, kw_only=True)
class ReportedUsage:
    """Usage as a provider reports it in a `finish` part: any count may be missing (None)."""
    input_tokens: int | None = ...
    output_tokens: int | None = ...
    cached_input_tokens: int | None = ...
    cache_write_input_tokens: int | None = ...
    reasoning_tokens: int | None = ...

# ResponseFormat (lugos.core._domain.model_call)
ResponseFormat: TypeAlias = TextFormat | JsonFormat

# Returned (lugos.core._domain.outcomes)
@tag("type", "returned")
@dataclass(frozen=True, slots=True, kw_only=True)
class Returned:
    """The tool returned `value`; `usage` is what it reported, if anything."""
    value: JsonValue
    usage: PartialUsage | None = ...

# RunClaim (lugos.core._ports.approval_store)
@dataclass(frozen=True, slots=True, kw_only=True)
class RunClaim:
    """The outcome of `claim_run`: `conflict` carries the run the store holds."""
    kind: Literal["ok", "conflict"]
    run: StoredRun
    ...

# RunEnd (lugos.core._domain.outcomes)
RunEnd: TypeAlias = ErrorEnd | StopEnd

# RunFailed (lugos.core._domain.events)
@tag("type", "run.error")
@dataclass(frozen=True, slots=True, kw_only=True)
class RunFailed:
    """`run.error`: the run failed, with its error as plain data."""
    error: SerializableError
    ...

# RunFinished (lugos.core._domain.events)
@tag("type", "run.finished")
@dataclass(frozen=True, slots=True, kw_only=True)
class RunFinished:
    """`run.finished`: the run ended; `output` is absent (`UNSET`), JSON `null` or a value."""
    stop_reason: StopReason
    output: JsonValue | Absent = ...

# RunHandle (lugos.core._runtime.run_handle)
class RunHandle:
    """A single-consumer stream of a run's events, plus its result folded from the same events.

    Nothing runs until the handle is iterated with `async for` or `result` is read. When nobody
    iterates, awaiting `result` drains the stream itself. A second iteration, or one after
    `result` claimed the stream, raises `LugosError` `run_consumed`. Closing the iteration before
    the run ended (`aclose()`) aborts the run; cancelling the consumer's task fires the tools'
    signal and raises `CancelledError` to it. Until the run ends, each read of `result` gives a new
    future: cancelling one (`asyncio.wait_for`, `asyncio.timeout`) aborts the run, and a later
    await gives the aborted result.
    """
    def __init__(self, source: AsyncGenerator[AgentEvent, None], stop: Callable[[], None]) -> None:
        """Wrap the run's event stream and the function that aborts the run."""
        ...
    
    def __aiter__(self) -> AsyncGenerator[AgentEvent, None]:
        """Return the run's events, as they happen."""
        ...
    
    @property
    def result(self) -> asyncio.Future[RunResult]:
        """The run's result, folded from its events; awaiting it runs the rest of the run.

        Until the run ends, every read gives a new future that the one shared drain settles, so
        cancelling a waiter aborts the run without losing its result; once it ended, every read
        gives the same settled future.
        """
        ...

# RunInput (lugos.core._domain.content)
RunInput: TypeAlias = str | tuple[ContentPart, ...]

# RunRecord (lugos.core._ports.run_store)
@dataclass(frozen=True, slots=True, kw_only=True)
class RunRecord:
    """What a run store holds for one run. `version` is the fencing token, bumped by `acquire`."""
    run_id: str
    state: SerializedRunState
    status: RunStatus
    version: int
    journal: tuple[JournalEntry, ...]
    end: RunEnd | None = ...
    lease: Lease | None = ...

# RunResult (lugos.core._domain.run_result)
@dataclass(frozen=True, slots=True, kw_only=True)
class RunResult:
    """The outcome of a run: its output, if any, its summed usage, and how it ended.

    Exactly one of `stop_reason` (from `run.finished`) and `error` (from `run.error`) is set;
    `state` is the state of an interrupted run, from its `interrupt` event.
    """
    output: JsonValue | Absent = ...
    usage: Usage = ...
    stop_reason: StopReason | None = ...
    error: SerializableError | None = ...
    state: SerializedRunState | None = ...

# RunStarted (lugos.core._domain.events)
@tag("type", "run.started")
@dataclass(frozen=True, slots=True, kw_only=True)
class RunStarted:
    """`run.started`: the run began, with the agent's name and its model's id."""
    run_id: str
    agent: str
    model: str | None = ...

# RunStatus (lugos.core._ports.run_store)
RunStatus: TypeAlias = Literal["running", "interrupted", "ended"]

# RunStore (lugos.core._ports.run_store)
class RunStore(Protocol):
    """Keeps one record per run, implemented by an adapter (ADR 0008, section 1).

    Conflicts and lost leases are values, and the store never reads a clock. `create` stores a new
    record, or writes nothing and gives `conflict` when the run id exists. `acquire` succeeds only
    when `version` is current, the record is not `ended` and its lease is absent or expired at
    `now`: it increments `version`, sets the lease and the status `running`. `write` applies
    `update` only when the record is not `ended` and holds a lease of `owner` at `version`, else
    gives `lost`; it never changes `version`. Concurrent writes of distinct journal entries both
    persist; an `ended` record never changes.
    """
    async def create(self, record: RunRecord) -> Literal["ok", "conflict"]:
        """Store a new record."""
        ...
    
    async def load(self, run_id: str) -> RunRecord | None:
        """Return the run's record, or None."""
        ...
    
    async def acquire(self, run_id: str, version: int, lease: Lease, now: int) -> tuple[Literal["ok", "conflict"], RunRecord] | None:
        """Take the run's lease; None when the run is missing, else the outcome and the record."""
        ...
    
    async def write(self, run_id: str, owner: str, version: int, update: RunWrite) -> Literal["ok", "lost"]:
        """Apply `update` under the lease of `owner` at `version`."""
        ...

# RunWrite (lugos.core._ports.run_store)
@dataclass(frozen=True, slots=True, kw_only=True)
class RunWrite:
    """One write to a run record under its lease.

    `entry` replaces the journal entry with the same key, or is added; `expires_at` is the renewed
    expiry, or None to release the lease.
    """
    expires_at: int | None
    state: SerializedRunState | None = ...
    status: RunStatus | None = ...
    end: RunEnd | None = ...
    entry: JournalEntry | None = ...

# RunnableAgent (lugos.core._runtime.agent)
class RunnableAgent(Protocol):
    """What every consumer of an agent takes: an `Agent`, a wrapped one, or one that runs like it.

    A traced, audited or scored agent, or a class of the caller's own with this `name` and `run`,
    fits it with no base class, so it goes wherever an `Agent` goes.
    """
    @property
    def name(self) -> str:
        """The agent's name."""
        ...
    
    def run(self, input: RunInput | None = ..., *, context: object = ..., signal: AbortSignal | None = ..., model: ModelPort | None = ..., resume: SerializedRunState | None = ..., approvals: Approvals | None = ..., conversation: Conversation | None = ..., durable: SavePort | None = ...) -> RunHandle:
        """Start a run; nothing happens until its handle is iterated or awaited."""
        ...

# Save (lugos.core._domain.outcomes)
Save: TypeAlias = SaveState | SaveEntry | SaveEnd

# SaveEnd (lugos.core._domain.outcomes)
@dataclass(frozen=True, slots=True, kw_only=True)
class SaveEnd:
    """The save point that writes how the run ended, with its last state."""
    point: ClassVar[Literal["end"]] = ...
    state: SerializedRunState
    end: RunEnd

# SaveEntry (lugos.core._domain.outcomes)
@dataclass(frozen=True, slots=True, kw_only=True)
class SaveEntry:
    """A save point that writes a journal entry: before a tool call executes, or once it settled."""
    point: Literal["begin", "settle"]
    entry: JournalEntry
    ...

# SavePort (lugos.core._ports.run_store)
class SavePort(Protocol):
    """The port through which a durable run's shell executes its save points (ADR 0008, section 2).

    A run has at most one save in flight. A misused port answers `lost`; it never raises.
    """
    @property
    def journal(self) -> Sequence[JournalEntry]:
        """The journal the run starts with: empty for a new run, the record's for a resume."""
        ...
    
    async def save(self, save: Save) -> Literal["ok", "lost"]:
        """Execute one save point."""
        ...

# SaveState (lugos.core._domain.outcomes)
@dataclass(frozen=True, slots=True, kw_only=True)
class SaveState:
    """A save point that writes the run's state: a checkpoint, or the state of an interrupt."""
    point: CheckpointPoint | Literal["interrupt"]
    state: SerializedRunState
    ...

# SerializableError (lugos.core._domain.serializable_error)
@dataclass(frozen=True, slots=True, kw_only=True)
class SerializableError:
    """An error as `run.error` carries it: its class name, its message and its code, if any."""
    name: str
    message: str
    code: str | None = ...

# SerializedRunState (lugos.core._domain.run_state)
@dataclass(frozen=True, slots=True, kw_only=True)
class SerializedRunState:
    """The versioned, JSON-safe projection of a run, at `version` 1.

    `end_output` is the end tool's value recorded before an interrupt: absent (`UNSET`) or any JSON
    value, `None` included. `saved` is the save point of a checkpoint; an interrupt state has none.
    """
    run_id: str
    agent: str
    messages: tuple[Message, ...]
    step: int
    usage: Usage
    pending_tool_calls: tuple[ToolCall, ...]
    tool_results: tuple[ToolResult, ...]
    approvals: tuple[ApprovalRequest, ...]
    end_output: JsonValue | Absent = ...
    conversation: ConversationRef | None = ...
    saved: CheckpointPoint | None = ...
    version: Literal[1] = ...

# StepContext (lugos.core._ports.middleware)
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
    ...

# StepStarted (lugos.core._domain.events)
@tag("type", "step.started")
@dataclass(frozen=True, slots=True, kw_only=True)
class StepStarted:
    """`step.started`: a step, numbered from 1, began."""
    step: int
    ...

# StopEnd (lugos.core._domain.outcomes)
@dataclass(frozen=True, slots=True, kw_only=True)
class StopEnd:
    """A run that finished: its stop reason, and its output as JSON data, if any (`UNSET`)."""
    stop_reason: StopReason
    output: JsonValue | Absent = ...

# StopReason (lugos.core._domain.events)
StopReason: TypeAlias = Literal["end", "max_steps", "budget", "aborted", "interrupted", "denied"]

# StoredRun (lugos.core._ports.approval_store)
@dataclass(frozen=True, slots=True, kw_only=True)
class StoredRun:
    """The latest state of a run, with its version and whether a resume claimed it."""
    state: SerializedRunState
    version: int
    claimed: bool
    ...

# SystemMessage (lugos.core._domain.messages)
@tag("role", "system")
@dataclass(frozen=True, slots=True, kw_only=True)
class SystemMessage:
    """Trusted instructions. Untrusted content never goes here."""
    content: str
    ...

# TextDelta (lugos.core._domain.events)
@tag("type", "text.delta")
@dataclass(frozen=True, slots=True, kw_only=True)
class TextDelta:
    """`text.delta`: a piece of the reply's text."""
    message_id: str
    delta: str
    ...

# TextDeltaPart (lugos.core._domain.model_call)
@tag("type", "text-delta")
@dataclass(frozen=True, slots=True, kw_only=True)
class TextDeltaPart:
    """A piece of the reply's text."""
    delta: str
    ...

# TextFormat (lugos.core._domain.model_call)
@tag("type", "text")
@dataclass(frozen=True, slots=True, kw_only=True)
class TextFormat:
    """The reply is text."""
    ...

# TextPart (lugos.core._domain.content)
@tag("type", "text")
@dataclass(frozen=True, slots=True, kw_only=True)
class TextPart:
    """A part of a message holding text."""
    text: str
    ...

# Threw (lugos.core._domain.outcomes)
@tag("type", "threw")
@dataclass(frozen=True, slots=True, kw_only=True)
class Threw:
    """The tool raised `error`."""
    error: SerializableError
    usage: PartialUsage | None = ...

# Tool (lugos.core._ports.tool)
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
    validate: Validator[_Input] | None = ...
    idempotent: bool = ...
    needs_approval: bool | Callable[[_Input, ToolContext], bool | Awaitable[bool]] = ...
    elicitation: Callable[[_Input], Elicitation] | None = ...

# ToolCall (lugos.core._domain.tool_call)
@tag("type", "tool-call")
@dataclass(frozen=True, slots=True, kw_only=True)
class ToolCall:
    """One request by the model to run a tool. `input` is the JSON text the model sent, unmodified.

    In an assistant message and in a model stream, a `ToolCall` is the `tool-call` part.
    """
    call_id: str
    name: str
    input: str
    ...

# ToolCallPart (lugos.core._domain.messages)
ToolCallPart: TypeAlias = ToolCall

# ToolCalled (lugos.core._domain.events)
@tag("type", "tool.call")
@dataclass(frozen=True, slots=True, kw_only=True)
class ToolCalled:
    """`tool.call`: the model asked for a tool call."""
    call: ToolCall
    ...

# ToolChoice (lugos.core._domain.model_call)
ToolChoice: TypeAlias = Literal["auto", "none", "required"] | NamedTool

# ToolContent (lugos.core._domain.tool_call)
@dataclass(frozen=True, slots=True, kw_only=True)
class ToolContent:
    """Tool content as a tool returns it: inline parts and a JSON value; made by `tool_content`.

    Only an instance of this class is one: a plain mapping with the same keys is a value.
    """
    content: tuple[ContentPart, ...]
    output: JsonValue = ...

# ToolContext (lugos.core._ports.tool)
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
    answer: JsonValue | Absent = ...
    carry: JsonValue | Absent = ...
    report_usage: Callable[[PartialUsage], None] | None = ...

# ToolElicitation (lugos.core._domain.decision)
@dataclass(frozen=True, slots=True, kw_only=True)
class ToolElicitation:
    """What a tool returns from `execute` to ask the user; an approved resume runs the call again.

    The resumed call gets the answer as `ctx.answer` and `carry`, the tool's opaque state, as
    `ctx.carry`. Only an instance of this class is an ask: a plain mapping with the same keys is a
    value.
    """
    elicitation: Elicitation
    carry: JsonValue | Absent = ...

# ToolError (lugos.core._domain.tool_call)
@dataclass(frozen=True, slots=True, kw_only=True)
class ToolError:
    """What a tool returns to produce a coded error result `{code, message}` without raising.

    Only an instance of this class is one: a plain mapping with the same keys is a value.
    """
    code: ToolErrorCode
    message: str
    ...

# ToolErrorCode (lugos.core._domain.tool_call)
ToolErrorCode: TypeAlias = Literal["input_invalid", "output_invalid", "tool_timeout", "tool_failed", "unknown_tool", "tool_not_offered", "denied", "tool_outcome_unknown",]

# ToolMessage (lugos.core._domain.messages)
@tag("role", "tool")
@dataclass(frozen=True, slots=True, kw_only=True)
class ToolMessage:
    """The results of tool calls: untrusted content."""
    content: tuple[ToolResult, ...] = ...

# ToolOutcome (lugos.core._domain.outcomes)
ToolOutcome: TypeAlias = (Returned | Attached | Threw | Coded | InvalidInput | ApprovalNeeded | UnknownOutcome)

# ToolResult (lugos.core._domain.tool_call)
@tag("type", "tool-result")
@dataclass(frozen=True, slots=True, kw_only=True)
class ToolResult:
    """The answer to one tool call: a value, an error, a denial or tool content. Always untrusted.

    For `error` and `denied`, `output` is a tool error `{code, message}` sent back to the model;
    for `content`, `output` is the JSON value and `content` the parts the tool returned, set
    exactly then. In a tool message, a `ToolResult` is the `tool-result` part.
    """
    call_id: str
    name: str
    kind: ToolResultKind
    output: JsonValue
    content: tuple[ContentPart, ...] | None = ...

# ToolResultKind (lugos.core._domain.tool_call)
ToolResultKind: TypeAlias = Literal["value", "error", "denied", "content"]

# ToolResultPart (lugos.core._domain.messages)
ToolResultPart: TypeAlias = ToolResult

# ToolResultReported (lugos.core._domain.events)
@tag("type", "tool.result")
@dataclass(frozen=True, slots=True, kw_only=True)
class ToolResultReported:
    """`tool.result`: a tool call's result, as the model will receive it."""
    result: ToolResult
    ...

# ToolSpec (lugos.core._domain.model_call)
@dataclass(frozen=True, slots=True, kw_only=True)
class ToolSpec:
    """A tool as the model sees it."""
    name: str
    description: str
    input_schema: JsonSchema
    ...

# TranscriptionPort (lugos.core._ports.transcription)
class TranscriptionPort(Protocol):
    """A speech-to-text model, implemented by an adapter."""
    @property
    def id(self) -> str:
        """`provider:model`."""
        ...
    
    async def transcribe(self, request: TranscriptionRequest, signal: AbortSignal) -> TranscriptionResponse:
        """Transcribe the audio; once `signal` fires, raise its reason, unwrapped."""
        ...

# TranscriptionRequest (lugos.core._ports.transcription)
@dataclass(frozen=True, slots=True, kw_only=True)
class TranscriptionRequest:
    """The audio to transcribe, its media type and its language, if known."""
    audio: bytes
    media_type: str
    language: str | None = ...

# TranscriptionResponse (lugos.core._ports.transcription)
@dataclass(frozen=True, slots=True, kw_only=True)
class TranscriptionResponse:
    """The transcript, its timed segments, and its language when the model reports it."""
    text: str
    segments: tuple[TranscriptionSegment, ...] = ...
    language: str | None = ...

# TranscriptionSegment (lugos.core._ports.transcription)
@dataclass(frozen=True, slots=True, kw_only=True)
class TranscriptionSegment:
    """A timed piece of a transcript, in seconds."""
    start: float
    end: float
    text: str
    ...

# UnknownOutcome (lugos.core._domain.outcomes)
@dataclass(frozen=True, slots=True, kw_only=True)
class UnknownOutcome:
    """The tool call may have run: its begin is journaled and its settle is not."""
    request_id: str
    effect: Effect
    idempotent: bool
    usage: PartialUsage | None = ...

# Unset (lugos.core._domain.json)
class Unset(Enum):
    """The type of `UNSET`."""
    UNSET = ...
    def __repr__(self) -> str:
        """Write the marker as its name."""
        ...

# Usage (lugos.core._domain.usage)
@dataclass(frozen=True, slots=True, kw_only=True)
class Usage:
    """Tokens consumed by one model call or summed over a run.

    `estimated` is set when a count was not reported and its worst case was charged instead. The
    detail counts are subsets of the totals: cache reads and writes of `input_tokens`, reasoning of
    `output_tokens`; a detail is None when it is unknown.
    """
    input_tokens: int
    output_tokens: int
    cached_input_tokens: int | None = ...
    cache_write_input_tokens: int | None = ...
    reasoning_tokens: int | None = ...
    estimated: bool = ...

# UsageReported (lugos.core._domain.events)
@tag("type", "usage")
@dataclass(frozen=True, slots=True, kw_only=True)
class UsageReported:
    """`usage`: the tokens of one model call."""
    usage: Usage
    ...

# UserMessage (lugos.core._domain.messages)
@tag("role", "user")
@dataclass(frozen=True, slots=True, kw_only=True)
class UserMessage:
    """What the user wrote, text and media parts: untrusted content."""
    content: tuple[ContentPart, ...] = ...

# Valid (lugos.core._ports.tool)
@dataclass(frozen=True, slots=True, kw_only=True)
class Valid(Generic[_Value]):
    """The value passed its validator, which gives it back, possibly converted."""
    value: _Value
    ...

# Validator (lugos.core._ports.tool)
Validator: TypeAlias = Callable[[JsonValue], Valid[_Value] | Invalid | Awaitable[Valid[_Value] | Invalid]]

# VectorHit (lugos.core._ports.vector)
@dataclass(frozen=True, slots=True, kw_only=True)
class VectorHit:
    """One query result: a stored chunk without its vector; `similarity` is higher-is-better."""
    id: str
    document_id: str
    content: str
    metadata: Mapping[str, JsonValue]
    similarity: float
    ...

# VectorPort (lugos.core._ports.vector)
class VectorPort(Protocol):
    """A vector store, implemented by an adapter.

    `replace_document` is atomic: the document's old chunks disappear and the new ones appear
    together. `query` returns only hits whose metadata satisfies every clause of `filter`, as
    `matches_filter` defines it.
    """
    async def replace_document(self, document_id: str, fingerprint: str, chunks: Sequence[VectorRecord]) -> None:
        """Replace every chunk of the document, and its fingerprint, at once."""
        ...
    
    async def fingerprint(self, document_id: str) -> str | None:
        """Return the document's last stored fingerprint, or None for an unknown document."""
        ...
    
    async def delete_document(self, document_id: str) -> None:
        """Remove every chunk of the document, and its fingerprint."""
        ...
    
    async def query(self, vector: Sequence[float], top_k: int, filter: Filter) -> Sequence[VectorHit]:
        """Return at most `top_k` hits whose metadata satisfies `filter`, best first."""
        ...

# VectorRecord (lugos.core._ports.vector)
@dataclass(frozen=True, slots=True, kw_only=True)
class VectorRecord:
    """One stored chunk of a document, with its embedding."""
    id: str
    document_id: str
    content: str
    metadata: Mapping[str, JsonValue]
    vector: Sequence[float]
    ...

# add_usage (lugos.core._domain.usage)
def add_usage(a: Usage, b: Usage) -> Usage:
    """Sum two usages; a detail count is summed when either side has it, the other counting 0."""
    ...

# approval_answer_from_json (lugos.core._domain.decision)
def approval_answer_from_json(value: JsonValue, where: str = ...) -> ApprovalAnswer:
    """Read an approval answer."""
    ...

# approval_answer_to_json (lugos.core._domain.decision)
def approval_answer_to_json(answer: ApprovalAnswer) -> JsonObject:
    """Return the reference's JSON form of an approval answer."""
    ...

# approval_record_from_json (lugos.core._ports.approval_store)
def approval_record_from_json(value: JsonValue, where: str = ...) -> ApprovalRecord:
    """Read an approval record."""
    ...

# approval_record_to_json (lugos.core._ports.approval_store)
def approval_record_to_json(record: ApprovalRecord) -> JsonObject:
    """Return the reference's JSON form of an approval record."""
    ...

# approval_request_from_json (lugos.core._domain.decision)
def approval_request_from_json(value: JsonValue, where: str = ...) -> ApprovalRequest:
    """Read an approval request."""
    ...

# approval_request_to_json (lugos.core._domain.decision)
def approval_request_to_json(request: ApprovalRequest) -> JsonObject:
    """Return the reference's JSON form of an approval request."""
    ...

# define_agent (lugos.core._runtime.agent)
def define_agent(*, name: str, model: ModelPort, budget: Budget, instructions: str | None = ..., tools: Sequence[Tool[Never]] = ..., max_parallel_tools: int = ..., middleware: Sequence[Middleware] = ..., clock: Clock | None = ..., ids: IdGen | None = ..., output: OutputSchema | None = ..., tool_choice: ToolChoice | None = ..., end_on: str | None = ..., stream_text: Literal["live", "held"] | None = ...) -> Agent:
    """Check the configuration and return an agent. It performs no I/O and starts nothing.

    `clock` and `ids` default to the system time and random UUIDs; `max_parallel_tools` bounds the
    tool calls of one reply that run at the same time. Middleware hooks run in declaration order.
    Raises `LugosConfigError` for limits that are not a positive number of steps and of parallel
    tool calls or non-negative token counts, and for two tools of the same name.
    """
    ...

# event_from_json (lugos.core._domain.events)
def event_from_json(value: JsonValue) -> AgentEvent:
    """Read an event; an unknown type or a malformed event raises `LugosError` `wire_invalid`."""
    ...

# event_to_json (lugos.core._domain.events)
def event_to_json(event: AgentEvent) -> JsonObject:
    """Return the reference's JSON form of an event."""
    ...

# is_tool_content (lugos.core._domain.tool_call)
def is_tool_content(value: object) -> TypeGuard[ToolContent]:
    """Tell whether `value` is tool content that `tool_content` made."""
    ...

# journal_entry_from_json (lugos.core._domain.outcomes)
def journal_entry_from_json(value: JsonValue, where: str = ...) -> JournalEntry:
    """Read a journal entry."""
    ...

# journal_entry_to_json (lugos.core._domain.outcomes)
def journal_entry_to_json(entry: JournalEntry) -> JsonObject:
    """Return the reference's JSON form of a journal entry."""
    ...

# json_text (lugos.core._domain.model_call)
def json_text(value: JsonValue) -> str:
    """Return the text of `JSON.stringify(value)`.

    It is compact, writes numbers as ECMAScript does (`1`, not `1.0`; `1e-7`; a large integer
    rounded to a double; `null` for a non-finite one), keeps non-ASCII characters as they are,
    escapes lone surrogates and puts the keys that are array indexes first, in ascending order,
    as an ECMAScript object does; the other keys keep their order. Every lugos package writes
    JSON text with it.
    """
    ...

# matches_filter (lugos.core._domain.filter)
def matches_filter(metadata: Mapping[str, JsonValue], filter: Filter) -> bool:
    """Return whether `metadata` satisfies every clause of `filter`.

    A clause holds when, for each of its keys, the metadata has that key with a strictly equal
    value: a boolean is never a number. A missing key never matches, not even `None`; an empty
    filter or clause holds.
    """
    ...

# message_from_json (lugos.core._domain.messages)
def message_from_json(value: JsonValue, where: str = ...) -> Message:
    """Read a message; a part its role does not hold raises `LugosError` `wire_invalid`."""
    ...

# message_to_json (lugos.core._domain.messages)
def message_to_json(message: Message) -> JsonObject:
    """Return the reference's JSON form of a message, with its `role`."""
    ...

# part_from_json (lugos.core._domain.messages)
def part_from_json(value: JsonValue, where: str = ...) -> MessagePart:
    """Read a message part of any type."""
    ...

# part_to_json (lugos.core._domain.messages)
def part_to_json(part: MessagePart) -> JsonObject:
    """Return the reference's JSON form of a message part, with its `type`."""
    ...

# partial_usage_from_json (lugos.core._domain.usage)
def partial_usage_from_json(value: JsonValue, where: str = ...) -> PartialUsage:
    """Read a partial usage."""
    ...

# partial_usage_to_json (lugos.core._domain.usage)
def partial_usage_to_json(usage: PartialUsage) -> JsonObject:
    """Return the reference's JSON form of a partial usage."""
    ...

# random_ids (lugos.core._runtime.ids)
random_ids: IdGen = ...

# request_byte_length (lugos.core._domain.model_call)
def request_byte_length(request: ModelRequest, *, media_tokens: int = ...) -> int:
    """Return the input-token bound of a model call, counting bytes and media parts.

    It is the UTF-8 byte length of the request's JSON text, where each image or file part counts
    `media_tokens` instead of its base64 `data`; a URL part's own bytes still count. Text stays
    bytes, conservative for byte-level tokenizers; a media part's count is an estimate.
    """
    ...

# result_from_events (lugos.core._domain.run_result)
def result_from_events(events: Iterable[AgentEvent]) -> RunResult:
    """Fold a run's events into its result, so that the result never disagrees with the stream."""
    ...

# result_to_json (lugos.core._domain.run_result)
def result_to_json(result: RunResult) -> JsonObject:
    """Return the reference's JSON form of a run result."""
    ...

# run_end_from_json (lugos.core._domain.outcomes)
def run_end_from_json(value: JsonValue, where: str = ...) -> RunEnd:
    """Read a run end: an `error`, or else a stop reason."""
    ...

# run_end_to_json (lugos.core._domain.outcomes)
def run_end_to_json(end: RunEnd) -> JsonObject:
    """Return the reference's JSON form of a run end."""
    ...

# run_record_from_json (lugos.core._ports.run_store)
def run_record_from_json(value: JsonValue, where: str = ...) -> RunRecord:
    """Read a run record."""
    ...

# run_record_to_json (lugos.core._ports.run_store)
def run_record_to_json(record: RunRecord) -> JsonObject:
    """Return the reference's JSON form of a run record."""
    ...

# run_state_from_json (lugos.core._domain.run_state)
def run_state_from_json(value: JsonValue, where: str = ...) -> SerializedRunState:
    """Read a serialized run state; a `version` other than 1 raises `LugosError` `wire_invalid`."""
    ...

# run_state_to_json (lugos.core._domain.run_state)
def run_state_to_json(state: SerializedRunState) -> JsonObject:
    """Return the reference's JSON form of a serialized run state."""
    ...

# serializable_error_from_json (lugos.core._domain.serializable_error)
def serializable_error_from_json(value: JsonValue, where: str = ...) -> SerializableError:
    """Read a serializable error."""
    ...

# serializable_error_to_json (lugos.core._domain.serializable_error)
def serializable_error_to_json(error: SerializableError) -> JsonObject:
    """Return the reference's JSON form of a serializable error."""
    ...

# stream_part_from_json (lugos.core._domain.model_call)
def stream_part_from_json(value: JsonValue) -> ModelStreamPart:
    """Read a stream part; an unknown or malformed part raises `LugosError` `wire_invalid`."""
    ...

# stream_part_to_json (lugos.core._domain.model_call)
def stream_part_to_json(part: ModelStreamPart) -> JsonObject:
    """Return the reference's JSON form of a stream part; an exception is written as its error."""
    ...

# timeout_signal (lugos.core._ports.abort)
def timeout_signal(ms: float) -> AbortSignal:
    """Return a signal that fires after `ms` milliseconds with a `TimeoutError`.

    The counterpart of the platform's `AbortSignal.timeout(ms)`: a deadline for a run, a model
    call or any wait that takes a signal. Its timer runs on the running event loop, so call it from
    a coroutine; nothing in lugos starts one on its own.
    """
    ...

# to_serializable_error (lugos.core._domain.serializable_error)
def to_serializable_error(error: object) -> SerializableError:
    """Turn anything an adapter raised into a `SerializableError`."""
    ...

# tool_call_from_json (lugos.core._domain.tool_call)
def tool_call_from_json(value: JsonValue, where: str = ...) -> ToolCall:
    """Read a tool call."""
    ...

# tool_call_to_json (lugos.core._domain.tool_call)
def tool_call_to_json(call: ToolCall) -> JsonObject:
    """Return the reference's JSON form of a tool call."""
    ...

# tool_content (lugos.core._domain.tool_call)
def tool_content(content: Sequence[ContentPart], output: JsonValue = ...) -> ToolContent:
    """Return what a tool returns to give the model text, images or PDFs besides its `output`.

    Its parts are inline only: a `url` part, a faulty part or tool content from the end tool gives
    a `tool_failed` result.
    """
    ...

# tool_result_from_json (lugos.core._domain.tool_call)
def tool_result_from_json(value: JsonValue, where: str = ...) -> ToolResult:
    """Read a tool result."""
    ...

# tool_result_to_json (lugos.core._domain.tool_call)
def tool_result_to_json(result: ToolResult) -> JsonObject:
    """Return the reference's JSON form of a tool result."""
    ...

# usage_from_json (lugos.core._domain.usage)
def usage_from_json(value: JsonValue, where: str = ...) -> Usage:
    """Read a usage; both totals are required."""
    ...

# usage_to_json (lugos.core._domain.usage)
def usage_to_json(usage: Usage) -> JsonObject:
    """Return the reference's JSON form of a usage."""
    ...
