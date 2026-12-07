# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# lugos.hitl: the declarations of __all__, from pyright --createstub (FR-LANG16).

# A2aTaskState (lugos.hitl._domain.task_status)
A2aTaskState: TypeAlias = Literal["TASK_STATE_UNSPECIFIED", "TASK_STATE_SUBMITTED", "TASK_STATE_WORKING", "TASK_STATE_COMPLETED", "TASK_STATE_FAILED", "TASK_STATE_CANCELED", "TASK_STATE_INPUT_REQUIRED", "TASK_STATE_REJECTED", "TASK_STATE_AUTH_REQUIRED",]

# AnswerInput (lugos.hitl._domain.requests)
@dataclass(frozen=True, slots=True, kw_only=True)
class AnswerInput:
    """A human's answer, with the actor recorded as `answered_by`."""
    actor: str
    answer: ApprovalAnswer
    ...

# AnswerOutcome (lugos.hitl._domain.requests)
@dataclass(frozen=True, slots=True, kw_only=True)
class AnswerOutcome:
    """The outcome of `answer`: `ok`, `conflict` and `expired` carry the record as read.

    `missing`, `invalid` and `forbidden` carry none and wrote nothing.
    """
    kind: Literal["ok", "conflict", "expired", "missing", "invalid", "forbidden"]
    record: ApprovalRecord | None = ...

# ApprovalDesk (lugos.hitl._runtime.approvals)
class ApprovalDesk:
    """Records, answers, queues and resumes approval requests. Every time comes from `clock`.

    The store compares and sets versions; the desk owns idempotency, expiry and the single resume
    of a run.
    """
    def __init__(self, store: ApprovalStore, clock: Clock, runs: DurableRuns | None) -> None:
        """Keep the stores and the clock; use `create_approvals`."""
        ...
    
    def durable_run(self) -> SavePort:
        """Return the save port of a new run, to pass as `durable` to `agent.run`.

        One port per run. Raises `LugosConfigError` on a desk created without `runs`.
        """
        ...
    
    async def record(self, events: AgentEvent | Sequence[AgentEvent], options: RecordOptions) -> tuple[ApprovalWrite, ...]:
        """Store the requests of a run's `interrupt` events, pending, and the run's latest state.

        Return one write per request: `conflict` when its `request_id` was already stored. The
        state is written once, unless the store already holds that same state. A desk with `runs`
        writes request records only, and raises `LugosConfigError` before writing anything when
        the run store holds no record of the run (a run started without `durable`).
        """
        ...
    
    async def get(self, request_id: str) -> ApprovalRecord | None:
        """Return the record as read now, so that an overdue pending request reads `expired`."""
        ...
    
    async def answer(self, request_id: str, input: AnswerInput) -> AnswerOutcome:
        """Answer a pending request; repeating the same answer returns the same record.

        An elicitation is answered only by its asker, else `forbidden`, approved with `content` its
        form accepts (stored with `action` `accept`) or denied, possibly with MCP's `action`. Other
        requests take neither `content` nor `action`. An answer that does not fit is `invalid`.
        """
        ...
    
    async def resume_options(self, run_id: str, *, agent: str | None = ...) -> ResumeReadiness:
        """Return the options to resume the run with, once every request of its state is answered.

        With `agent`, a run that another agent recorded reads as `missing` and stays unclaimed.
        `ResumeReady` means this caller claimed the run, at `version`, which `release` takes. On a
        desk with `runs` the run store decides: an ended run gives `ResumeEnded`, a live lease
        `claimed`, requests without an approval record `ResumeUnrecorded` (never denied);
        otherwise the run is acquired under a new lease and `ResumeReady.durable` is its port.
        """
        ...
    
    async def release(self, run_id: str, version: int) -> None:
        """Give up a claim that `resume_options` took at `version` and whose run could not start.

        When the run is still claimed at that version, its state is saved again, unclaimed. The
        answers stay. On a desk with `runs`, a lease still held at `version` is released: a run
        that had not started again reads `interrupted`, a recovered run reads `stranded`.
        """
        ...
    
    async def run_agent(self, run_id: str) -> str | None:
        """Return the name of the agent whose state the store holds for the run; None for none."""
        ...
    
    async def queue(self, assignee: str) -> tuple[ApprovalRecord, ...]:
        """Return the assignee's pending requests, by creation time; expired ones are left out."""
        ...

# ApprovalRecordOf (lugos.hitl._domain.slots)
class ApprovalRecordOf(Protocol[A_co]):
    """`ApprovalRecord` with an elicitation slot of type `A_co`, a dataclass."""
    __dataclass_fields__: ClassVar[dict[str, Field[object]]]
    request_id: Final[str]
    run_id: Final[str]
    assignees: Final[Sequence[str]]
    created_at: Final[int]
    expires_at: Final[int]
    status: Final[ApprovalStatus]
    version: Final[int]
    call_id: Final[str | None]
    tool_name: Final[str | None]
    input: Final[JsonValue | Absent]
    effect: Final[Effect | None]
    answered_by: Final[str | None]
    answered_at: Final[int | None]
    reason: Final[str | None]
    request_reason: Final[str | None]
    edited_input: Final[JsonValue | Absent]
    elicitation: Final[A_co | None]
    content: Final[JsonValue | Absent]
    action: Final[ApprovalAction | None]
    outcome_unknown: Final[OutcomeUnknown | None]
    ...

# ApprovalWriteOf (lugos.hitl._domain.slots)
class ApprovalWriteOf(Protocol[A_co]):
    """The outcome of `put` or `answer` over `ApprovalRecordOf[A_co]`."""
    kind: Final[Literal["ok", "conflict"]]
    record: Final[ApprovalRecordOf[A_co]]
    ...

# DurableRuns (lugos.hitl._runtime.approvals)
@dataclass(frozen=True, slots=True, kw_only=True)
class DurableRuns:
    """Where a desk keeps durable runs: a run store, the lease owners' ids and the lease length.

    `lease_ms` is a positive whole number of milliseconds; `ids` is required.
    """
    store: RunStore
    ids: IdGen | None
    lease_ms: float
    ...

# Failed (lugos.hitl._domain.task_status)
@dataclass(frozen=True, slots=True, kw_only=True)
class Failed:
    """A failed run, with its error."""
    error: SerializableError
    ...

# Finished (lugos.hitl._domain.task_status)
@dataclass(frozen=True, slots=True, kw_only=True)
class Finished:
    """A finished run, with the stop reason and output of its `RunEnd` (absent: `UNSET`)."""
    stop_reason: FinishedStopReason
    output: JsonValue | Absent = ...

# FinishedStopReason (lugos.hitl._domain.task_status)
FinishedStopReason: TypeAlias = Literal["end", "max_steps", "budget", "aborted", "denied"]

# LabelsShape (lugos.hitl._runtime.managed)
LabelsShape: TypeAlias = Mapping[str, str]

# LifecycleShape (lugos.hitl._runtime.managed)
class LifecycleShape(Protocol):
    """The lifecycle methods of a managed store."""
    async def delete(self, id: str, *, scope: ScopeShape | None = ...) -> Literal["ok", "missing"]:
        """Delete the unit `id`; `missing` when there is none."""
        ...
    
    async def prune(self, query: PruneQueryShape, *, scope: ScopeShape | None = ...) -> Sequence[str]:
        """Delete the units last written before `query["before"]`; return their ids."""
        ...
    
    async def list(self, query: ListQueryShape, *, scope: ScopeShape | None = ...) -> PageShape:
        """Return one page of summaries ordered by `(updated_at, id)`."""
        ...

# ListQueryShape (lugos.hitl._runtime.managed)
class ListQueryShape(TypedDict):
    """`list`'s query: an integer `limit` from 1 to 1,000, an opaque `cursor`, closed filters."""
    limit: int
    cursor: NotRequired[str]
    labels: NotRequired[Mapping[str, str]]
    updated_before: NotRequired[float]
    updated_after: NotRequired[float]
    status: NotRequired[Sequence[RunStatus]]
    ...

# ManagedApprovalStoreBase (lugos.hitl._runtime.managed)
class ManagedApprovalStoreBase(LifecycleShape, Protocol[State_contra, Stored_co, Claim_co, Request, Written_co]):
    """A managed approval store: the `ApprovalStore` port, each method under an optional scope.

    Its unit is a run id: the stored run and every approval record of the run. Generic over its
    state and record classes: `ManagedApprovalStoreShape` at the core's, and
    `ManagedApprovalStoreOf[S, A]` at state and ask slots of the types `S` and `A`.
    """
    async def save_run(self, run_id: str, state: State_contra, *, scope: ScopeShape | None = ...) -> None:
        """Store a new latest state of the run, unclaimed, with a new version."""
        ...
    
    async def load_run(self, run_id: str, *, scope: ScopeShape | None = ...) -> Stored_co | None:
        """Return the run's latest state, or None."""
        ...
    
    async def claim_run(self, run_id: str, version: int, *, scope: ScopeShape | None = ...) -> Claim_co | None:
        """Claim the run when `version` is current and unclaimed; None for an unknown run."""
        ...
    
    async def put(self, record: Request, *, scope: ScopeShape | None = ...) -> Written_co:
        """Store a new record; `conflict` with the stored one when its `request_id` exists."""
        ...
    
    async def get(self, request_id: str, *, scope: ScopeShape | None = ...) -> Request | None:
        """Return the record of `request_id`, or None."""
        ...
    
    async def answer(self, request_id: str, version: int, update: ApprovalUpdate, *, scope: ScopeShape | None = ...) -> Written_co | None:
        """Apply `update` when `version` is current; None for an unknown request."""
        ...
    
    async def pending_for(self, assignee: str | None = ..., *, scope: ScopeShape | None = ...) -> Sequence[Request]:
        """List the pending records by `created_at`, for one assignee or all."""
        ...
    
    async def for_run(self, run_id: str, *, scope: ScopeShape | None = ...) -> Sequence[Request]:
        """List the records of one run."""
        ...

# ManagedApprovalStoreOf (lugos.hitl._runtime.managed)
ManagedApprovalStoreOf: TypeAlias = ManagedApprovalStoreBase[S, StoredRunOf[S], RunClaimOf[S], ApprovalRecordOf[A], ApprovalWriteOf[A]]

# ManagedApprovalStoreShape (lugos.hitl._runtime.managed)
ManagedApprovalStoreShape: TypeAlias = ManagedApprovalStoreBase[SerializedRunState, StoredRun, RunClaim, ApprovalRecord, ApprovalWrite]

# ManagedRunStoreBase (lugos.hitl._runtime.managed)
class ManagedRunStoreBase(LifecycleShape, Protocol[Record, Write_contra]):
    """A managed run store: the `RunStore` port, each method under an optional scope.

    Generic over its record classes: `ManagedRunStoreShape` at the core's, `ManagedRunStoreOf[S]`
    at records whose state slot has the type `S`.
    """
    async def create(self, record: Record, *, scope: ScopeShape | None = ...) -> Literal["ok", "conflict"]:
        """Store a new record; `conflict` when its `run_id` exists."""
        ...
    
    async def load(self, run_id: str, *, scope: ScopeShape | None = ...) -> Record | None:
        """Return the run's record, or None."""
        ...
    
    async def acquire(self, run_id: str, version: int, lease: Lease, now: int, *, scope: ScopeShape | None = ...) -> tuple[Literal["ok", "conflict"], Record] | None:
        """Take the run's lease at `version`; None for an unknown run."""
        ...
    
    async def write(self, run_id: str, owner: str, version: int, update: Write_contra, *, scope: ScopeShape | None = ...) -> Literal["ok", "lost"]:
        """Apply `update` under the lease of `owner` at `version`."""
        ...

# ManagedRunStoreOf (lugos.hitl._runtime.managed)
ManagedRunStoreOf: TypeAlias = ManagedRunStoreBase[RunRecordOf[S], RunWriteOf[S]]

# ManagedRunStoreShape (lugos.hitl._runtime.managed)
ManagedRunStoreShape: TypeAlias = ManagedRunStoreBase[RunRecord, RunWrite]

# McpTaskStatus (lugos.hitl._domain.task_status)
McpTaskStatus: TypeAlias = Literal["working", "input_required", "completed", "cancelled", "failed"]

# MemoryApprovalStore (lugos.hitl._runtime.memory_store)
class MemoryApprovalStore(MemoryApprovalStoreOf[SerializedRunState, StoredRun, RunClaim, ApprovalRecord, ApprovalWrite]):
    """An in-memory `ApprovalStore` that serializes to JSON, for tests and single processes.

    Each method reads, decides and writes without awaiting, so concurrent writes never lose one
    another. Rows keep the order in which their ids were first written, as the reference's. Every
    method takes a keyword `scope` whose tenant is a partition of its own; `delete`, `prune` and
    `list` act on run ids: a run's stored run and every approval record of the run.
    """
    def __init__(self, clock: Clock | None = ..., runs: Sequence[Row[StoredRun]] = ..., records: Sequence[Row[ApprovalRecord]] = ...) -> None:
        """Start with `runs` and `records`; use `memory_approval_store` or `from_json`."""
        ...
    
    def to_json(self) -> JsonValue:
        """Return the store's JSON form, the reference's: `{ runs, records }`, rows in order.

        A store given a clock writes each row's tenant, labels and `updatedAt`; one given none
        writes only a row's tenant, as a store written before M14.
        """
        ...
    
    @staticmethod
    def from_json(value: JsonValue, clock: Clock | None = ...) -> MemoryApprovalStore:
        """Return a store holding what `to_json` returned, for example after a JSON round trip.

        A form written before M14 loads as unscoped rows with no labels and `updated_at` 0. Given a
        `clock`, the store is managed, as `memory_approval_store`'s. Any other form raises
        `LugosError` with the code `wire_invalid`.
        """
        ...

# MemoryApprovalStoreOf (lugos.hitl._runtime.memory_store)
class MemoryApprovalStoreOf(Generic[State, Stored, Claim, Request, Written]):
    """An in-memory approval store over the state and record classes given.

    See `MemoryApprovalStore`. It copies a record with `dataclasses.replace`, so it keeps whatever
    its slots hold; a subclass builds its stored runs, claims and writes.
    """
    def __init__(self, clock: Clock | None = ..., runs: Sequence[Row[Stored]] = ..., records: Sequence[Row[Request]] = ...) -> None:
        """Start with `runs` and `records`; use `memory_approval_store`."""
        ...
    
    async def save_run(self, run_id: str, state: State, *, scope: ScopeShape | None = ...) -> None:
        """Store a new latest state of the run, unclaimed, with a new version."""
        ...
    
    async def load_run(self, run_id: str, *, scope: ScopeShape | None = ...) -> Stored | None:
        """Return the run's latest state, or None."""
        ...
    
    async def claim_run(self, run_id: str, version: int, *, scope: ScopeShape | None = ...) -> Claim | None:
        """Claim the run when `version` is current and unclaimed; None for an unknown run."""
        ...
    
    async def put(self, record: Request, *, scope: ScopeShape | None = ...) -> Written:
        """Store a new record; `conflict` with the stored one when its `request_id` exists."""
        ...
    
    async def get(self, request_id: str, *, scope: ScopeShape | None = ...) -> Request | None:
        """Return the record of `request_id`, or None."""
        ...
    
    async def answer(self, request_id: str, version: int, update: ApprovalUpdate, *, scope: ScopeShape | None = ...) -> Written | None:
        """Apply `update` and increment the version when `version` is current; None if unknown."""
        ...
    
    async def pending_for(self, assignee: str | None = ..., *, scope: ScopeShape | None = ...) -> Sequence[Request]:
        """List the stored pending records by `created_at`, for one assignee or all."""
        ...
    
    async def for_run(self, run_id: str, *, scope: ScopeShape | None = ...) -> Sequence[Request]:
        """List the records of one run."""
        ...
    
    async def delete(self, id: str, *, scope: ScopeShape | None = ...) -> Literal["ok", "missing"]:
        """Delete the unit of a run id: its stored run and records; `missing` when none."""
        ...
    
    async def prune(self, query: PruneQueryShape, *, scope: ScopeShape | None = ...) -> Sequence[str]:
        """Delete the old units that hold a stored run and no request answerable at `before`.

        A unit goes when it was last written before `before`; at most `limit` go. Return their run
        ids. Raise `LugosConfigError` for an invalid query.
        """
        ...
    
    async def list(self, query: ListQueryShape, *, scope: ScopeShape | None = ...) -> PageShape:
        """Return one page of unit summaries, ordered by `(updated_at, id)`.

        Raise `LugosConfigError` for an invalid limit, cursor or time filter.
        """
        ...

# MemoryRunStore (lugos.hitl._runtime.memory_run_store)
class MemoryRunStore(MemoryRunStoreOf[RunRecord, RunWrite]):
    """An in-memory `RunStore`, for tests and single-process applications.

    Each method reads, decides and writes without awaiting, so concurrent writes never lose one
    another. Records are frozen, so the store hands out the records it holds. Every method takes
    a keyword `scope` whose tenant is a partition of its own; every write stamps the record's
    `updated_at` with the store's clock.
    """
    ...

# MemoryRunStoreOf (lugos.hitl._runtime.memory_run_store)
class MemoryRunStoreOf(Generic[Record, Write]):
    """An in-memory run store over the record classes `Record` and `Write`; see `MemoryRunStore`.

    It copies a record with `dataclasses.replace`, so it keeps whatever its state slot holds.
    """
    def __init__(self, clock: Clock) -> None:
        """Start empty; use `memory_run_store`."""
        ...
    
    async def create(self, record: Record, *, scope: ScopeShape | None = ...) -> Literal["ok", "conflict"]:
        """Store a new record; `conflict` when its `run_id` exists."""
        ...
    
    async def load(self, run_id: str, *, scope: ScopeShape | None = ...) -> Record | None:
        """Return the run's record, or None."""
        ...
    
    async def acquire(self, run_id: str, version: int, lease: Lease, now: int, *, scope: ScopeShape | None = ...) -> tuple[Literal["ok", "conflict"], Record] | None:
        """Take the run's lease at `version` when it is free and the run has not ended.

        The version increments, and the status becomes `running`; None for an unknown run.
        """
        ...
    
    async def write(self, run_id: str, owner: str, version: int, update: Write, *, scope: ScopeShape | None = ...) -> Literal["ok", "lost"]:
        """Apply `update` under the lease of `owner` at `version`, unless the run has ended.

        A journal entry replaces the one with the same key, or is added; the lease is renewed,
        or released when `expires_at` is None.
        """
        ...
    
    async def delete(self, id: str, *, scope: ScopeShape | None = ...) -> Literal["ok", "missing"]:
        """Delete the run's record, even under a live lease; `missing` when there is none."""
        ...
    
    async def prune(self, query: PruneQueryShape, *, scope: ScopeShape | None = ...) -> Sequence[str]:
        """Delete the records last written before `before` whose status is in `status`.

        `status` is `ended` by default; a running record is never deleted. At most `limit`
        records go; return their ids. Raise `LugosConfigError` for an invalid query.
        """
        ...
    
    async def list(self, query: ListQueryShape, *, scope: ScopeShape | None = ...) -> PageShape:
        """Return one page of run summaries, ordered by `(updated_at, id)`.

        Raise `LugosConfigError` for an invalid limit, cursor or time filter.
        """
        ...

# PageShape (lugos.hitl._runtime.managed)
class PageShape(TypedDict):
    """One page of `list`: its summaries, and the cursor of the next page unless it is the last."""
    items: Sequence[SummaryShape]
    cursor: NotRequired[str]
    ...

# PruneQueryShape (lugos.hitl._runtime.managed)
class PruneQueryShape(TypedDict):
    """`prune`'s query: units last written before a finite `before`, at most `limit` of them."""
    before: float
    limit: NotRequired[int]
    status: NotRequired[Sequence[Literal["ended", "interrupted"]]]
    ...

# RecordOptions (lugos.hitl._domain.requests)
@dataclass(frozen=True, slots=True, kw_only=True)
class RecordOptions:
    """Who may answer the requests of an interrupt, and how long they stay answerable.

    `ttl_ms` is a positive whole number of milliseconds from the time of `record`; a request
    expires once `expires_at` is reached. An elicitation request is assigned to its `asker` alone,
    the user it asks; recording one needs `asker`.
    """
    assignees: Sequence[str]
    ttl_ms: float
    asker: str | None = ...

# ResumeEnded (lugos.hitl._runtime.approvals)
@dataclass(frozen=True, slots=True, kw_only=True)
class ResumeEnded:
    """The durable run has ended."""
    end: RunEnd
    ...

# ResumePending (lugos.hitl._runtime.approvals)
@dataclass(frozen=True, slots=True, kw_only=True)
class ResumePending:
    """Requests of the run are still pending."""
    pending: tuple[ApprovalRecord, ...]
    ...

# ResumeReadiness (lugos.hitl._runtime.approvals)
ResumeReadiness: TypeAlias = (ResumeReady | ResumePending | ResumeUnavailable | ResumeUnrecorded | ResumeEnded)

# ResumeReady (lugos.hitl._runtime.approvals)
@dataclass(frozen=True, slots=True, kw_only=True)
class ResumeReady:
    """The run is claimed by this caller at `version`, ready to resume with `approvals`."""
    resume: SerializedRunState
    approvals: Approvals
    version: int
    durable: SavePort | None = ...

# ResumeUnavailable (lugos.hitl._runtime.approvals)
@dataclass(frozen=True, slots=True, kw_only=True)
class ResumeUnavailable:
    """The run is claimed by another caller, or missing."""
    reason: Literal["claimed", "missing"]
    ...

# ResumeUnrecorded (lugos.hitl._runtime.approvals)
@dataclass(frozen=True, slots=True, kw_only=True)
class ResumeUnrecorded:
    """The interrupt events of a durable run whose requests have no approval record yet."""
    requests: tuple[Interrupted, ...]
    ...

# RunClaimOf (lugos.hitl._domain.slots)
class RunClaimOf(Protocol[S_co]):
    """The outcome of `claim_run` over `StoredRunOf[S_co]`."""
    kind: Final[Literal["ok", "conflict"]]
    run: Final[StoredRunOf[S_co]]
    ...

# RunRecordOf (lugos.hitl._domain.slots)
class RunRecordOf(Protocol[S_co]):
    """`RunRecord` with a state slot of type `S_co`, a dataclass."""
    __dataclass_fields__: ClassVar[dict[str, Field[object]]]
    run_id: Final[str]
    state: Final[S_co]
    status: Final[RunStatus]
    version: Final[int]
    journal: Final[Sequence[JournalEntry]]
    end: Final[RunEnd | None]
    lease: Final[Lease | None]
    ...

# RunStatus (lugos.hitl._domain.task_status)
RunStatus: TypeAlias = Unfinished | Finished | Failed

# RunWriteOf (lugos.hitl._domain.slots)
class RunWriteOf(Protocol[S_co]):
    """`RunWrite` with a state slot of type `S_co`: None keeps the state."""
    expires_at: Final[int | None]
    state: Final[S_co | None]
    status: Final[RunStatus | None]
    end: Final[RunEnd | None]
    entry: Final[JournalEntry | None]
    ...

# ScopeShape (lugos.hitl._runtime.managed)
class ScopeShape(TypedDict, total=False):
    """A managed store method's scope: `tenant` partitions every method, absent included."""
    tenant: str
    labels: LabelsShape
    ...

# StoredRunOf (lugos.hitl._domain.slots)
class StoredRunOf(Protocol[S_co]):
    """`StoredRun` with a state slot of type `S_co`, a dataclass."""
    __dataclass_fields__: ClassVar[dict[str, Field[object]]]
    state: Final[S_co]
    version: Final[int]
    claimed: Final[bool]
    ...

# SummaryShape (lugos.hitl._runtime.managed)
class SummaryShape(TypedDict):
    """One listed unit: its id, last write time and labels, and a run's status."""
    id: str
    updated_at: int
    labels: LabelsShape
    status: NotRequired[RunStatus]
    ...

# Unfinished (lugos.hitl._domain.task_status)
@dataclass(frozen=True, slots=True, kw_only=True)
class Unfinished:
    """A run that has not finished: `running`, `stranded` or `interrupted`."""
    kind: Literal["running", "stranded", "interrupted"]
    ...

# a2a_task_state (lugos.hitl._domain.task_status)
def a2a_task_state(status: RunStatus) -> A2aTaskState:
    """Return the A2A `TaskState` of a run status.

    `TASK_STATE_UNSPECIFIED`, `TASK_STATE_SUBMITTED` and `TASK_STATE_AUTH_REQUIRED` are never
    produced.
    """
    ...

# ask_tool (lugos.hitl._runtime.ask_tool)
def ask_tool(*, name: str = ..., description: str = ...) -> Tool[Elicitation]:
    """Return a tool that asks the user a question.

    Its input is MCP's form request `{ mode?: 'form', message, requestedSchema }`, checked by
    `parse_elicitation`, and a call always interrupts with that `elicitation`. Resumed with an
    accepted answer, it returns MCP's `{ action: 'accept', content }`; an answer its form refuses
    gives an `input_invalid` result. Name `ask` by default, effect `read`; the default
    description warns against asking for secrets.
    """
    ...

# check_elicitation (lugos.hitl._domain.elicitation)
def check_elicitation(schema: JsonValue, content: JsonValue) -> tuple[str, ...]:
    """Return the issues of an answer's `content` against a form's `requestedSchema`; none fits.

    `content` holds only the form's properties, every required one, each value of its schema's type
    with no coercion. String lengths count code points; `format` is not checked.
    """
    ...

# create_approvals (lugos.hitl._runtime.approvals)
def create_approvals(*, store: ApprovalStore, clock: Clock, runs: DurableRuns | None = ...) -> ApprovalDesk:
    """Return an approval desk over `store`, reading every time from `clock`.

    With `runs`, run state lives in the run store under leases: `durable_run` gives a new run's
    save port, and `resume_options` acquires a run whose lease is free. Raises `LugosConfigError`
    when `runs` has no `ids` or a `lease_ms` that is not a positive whole number.
    """
    ...

# mcp_task_status (lugos.hitl._domain.task_status)
def mcp_task_status(status: RunStatus) -> McpTaskStatus:
    """Return the MCP `TaskStatus` of a run status.

    An ended run is `completed`, its result carrying any error, except an aborted one,
    `cancelled`; MCP's `failed` is for JSON-RPC errors and is never produced.
    """
    ...

# memory_approval_store (lugos.hitl._runtime.memory_store)
@overload
def memory_approval_store(clock: Clock | None = ..., *, opaque: Literal[False] = ...) -> MemoryApprovalStore:
    ...

# memory_run_store (lugos.hitl._runtime.memory_run_store)
@overload
def memory_run_store(clock: Clock | None = ..., *, opaque: Literal[False] = ...) -> MemoryRunStore:
    ...

# parse_elicitation (lugos.hitl._domain.elicitation)
def parse_elicitation(input: JsonValue) -> Valid[Elicitation] | Invalid:
    """Read the `ask` tool's input: MCP's `ElicitRequestFormParams`, and no other key.

    A valid input gives its `message` and `requestedSchema`, without `mode`; anything else gives
    its issues.
    """
    ...

# run_status (lugos.hitl._domain.task_status)
def run_status(record: RunRecord, now: int) -> RunStatus:
    """Return the status of a run as its record reads at `now`.

    `running` while its lease is live, `stranded` once the lease is absent or `expires_at <= now`,
    `interrupted`, `finished` with the stop reason and output of its `RunEnd`, or `failed` with
    its error. An `ended` record without its `RunEnd` reads as failed.
    """
    ...

# run_status_from_json (lugos.hitl._domain.task_status)
def run_status_from_json(value: JsonValue) -> RunStatus:
    """Read a run status; any other form raises `LugosError` with the code `wire_invalid`."""
    ...

# run_status_to_json (lugos.hitl._domain.task_status)
def run_status_to_json(status: RunStatus) -> JsonObject:
    """Return the reference's JSON form of a run status: `{ kind, ... }`, camelCase keys."""
    ...
