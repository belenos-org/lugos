# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# lugos.governance: the declarations of __all__, from pyright --createstub (FR-LANG16).

# Aead (lugos.governance._runtime.keys)
class Aead(Protocol):
    """An AEAD over one key, with the method signatures of `cryptography`'s `AESGCM`."""
    def encrypt(self, nonce: bytes, data: bytes, associated_data: bytes, /) -> bytes:
        """Return the ciphertext of `data` followed by its tag."""
        ...
    
    def decrypt(self, nonce: bytes, data: bytes, associated_data: bytes, /) -> bytes:
        """Return the plaintext of `data`, ciphertext and tag; raise if it does not authenticate."""
        ...

# AeadFactory (lugos.governance._runtime.keys)
AeadFactory: TypeAlias = Callable[[bytes], Aead]

# ApprovalRecordOf
from lugos.hitl import ApprovalRecordOf as ApprovalRecordOf

# ApprovalStoreView (lugos.governance._runtime.scoped)
class ApprovalStoreView(_View):
    """An approval store bound to one scope: it goes wherever an `ApprovalStore` goes."""
    def __init__(self, store: ManagedApprovalStore, scope: Scope) -> None:
        """Bind `store` to `scope`; use `scoped`."""
        ...
    
    async def save_run(self, run_id: str, state: SerializedRunState) -> None:
        """Store a new latest state of the run under the view's scope."""
        ...
    
    async def load_run(self, run_id: str) -> StoredRun | None:
        """Return the run's latest state under the view's scope, or None."""
        ...
    
    async def claim_run(self, run_id: str, version: int) -> RunClaim | None:
        """Claim the run under the view's scope."""
        ...
    
    async def put(self, record: ApprovalRecord) -> ApprovalWrite:
        """Store a new record under the view's scope."""
        ...
    
    async def get(self, request_id: str) -> ApprovalRecord | None:
        """Return the record of `request_id` under the view's scope, or None."""
        ...
    
    async def answer(self, request_id: str, version: int, update: ApprovalUpdate) -> ApprovalWrite | None:
        """Apply `update` when `version` is current, under the view's scope."""
        ...
    
    async def pending_for(self, assignee: str | None = ...) -> Sequence[ApprovalRecord]:
        """List the pending records under the view's scope, for one assignee or all."""
        ...
    
    async def for_run(self, run_id: str) -> Sequence[ApprovalRecord]:
        """List the records of one run under the view's scope."""
        ...

# ApprovalWriteOf
from lugos.hitl import ApprovalWriteOf as ApprovalWriteOf

# AuditEntry (lugos.governance._domain.audit)
class AuditEntry(AuditFields, total=False):
    """One audit entry, its keys in the reference's order.

    `at` is the wrapper's clock, in milliseconds. `actor` is the wrapper's actor, the answering
    actor or the asker; `hook` is set on `hook.decision` only; `id` is the record a store entry is
    about; `outcome` is an answer status, a refusal, a decision kind, a stop reason, `error` or
    `ok`; `code` is an error code, a not-ready reason, `decline` or `cancel`, or
    `outcome_unknown`; `reason` is free text, written only with `content="entry"`.
    """
    at: Required[int]
    ...

# AuditOptions (lugos.governance._runtime.audit)
@dataclass(frozen=True, slots=True, kw_only=True)
class AuditOptions:
    """The options of the audit wrappers.

    `clock` gives each entry's `at`: it is required, as no file of this package reads the time.
    `actor` starts or resumes the runs, deletes or prunes: build the wrapper per request. With
    `content="entry"` entries hold free-text reasons, which are content; by default none.
    """
    sink: AuditSink
    clock: Clock
    actor: str | None = ...
    tenant: str | None = ...
    content: Literal["none", "entry"] = ...

# AuditSink (lugos.governance._runtime.audit)
AuditSink: TypeAlias = Callable[[AuditEntry], Awaitable[None] | None]

# AuditableAgent (lugos.governance._runtime.audited_agent)
class AuditableAgent(Protocol):
    """What `audited_agent` wraps: an `Agent`, a wrapped one, or any object that runs like one."""
    @property
    def name(self) -> str:
        """The agent's name."""
        ...
    
    def run(self, input: RunInput | None = ..., *, context: object = ..., signal: AbortSignal | None = ..., model: ModelPort | None = ..., resume: SerializedRunState | None = ..., approvals: Approvals | None = ..., conversation: Conversation | None = ..., durable: SavePort | None = ...) -> RunHandle:
        """Start a run; nothing happens until its handle is iterated or awaited."""
        ...

# AuditedAgent (lugos.governance._runtime.audited_agent)
class AuditedAgent:
    """An agent whose runs give audit entries; use `audited_agent`."""
    def __init__(self, agent: AuditableAgent, options: AuditOptions) -> None:
        """Keep the inner agent and the options; use `audited_agent`."""
        ...
    
    @property
    def name(self) -> str:
        """The inner agent's name."""
        ...
    
    def run(self, input: RunInput | None = ..., *, context: object = ..., signal: AbortSignal | None = ..., model: ModelPort | None = ..., resume: SerializedRunState | None = ..., approvals: Approvals | None = ..., conversation: Conversation | None = ..., durable: SavePort | None = ...) -> RunHandle:
        """Run the inner agent with the same options, auditing its events.

        Closing the iteration early aborts the inner run through a signal of the audited agent's
        own, never the caller's `signal`, and audits the rest of its events.
        """
        ...

# AuditedApprovalStore (lugos.governance._runtime.audited_store)
class AuditedApprovalStore(_Audited, Generic[State, Stored, Claim, Request, Written]):
    """A managed approval store whose `delete` and `prune` give audit entries."""
    def __init__(self, store: ManagedApprovalStoreBase[State, Stored, Claim, Request, Written], options: AuditOptions) -> None:
        """Wrap `store`; use `audited`."""
        ...
    
    async def save_run(self, run_id: str, state: State, *, scope: Scope | None = ...) -> None:
        """Store a new latest state of the run, as the store does."""
        ...
    
    async def load_run(self, run_id: str, *, scope: Scope | None = ...) -> Stored | None:
        """Return the run's latest state, as the store does."""
        ...
    
    async def claim_run(self, run_id: str, version: int, *, scope: Scope | None = ...) -> Claim | None:
        """Claim the run, as the store does."""
        ...
    
    async def put(self, record: Request, *, scope: Scope | None = ...) -> Written:
        """Store a new record, as the store does."""
        ...
    
    async def get(self, request_id: str, *, scope: Scope | None = ...) -> Request | None:
        """Return the record of `request_id`, as the store does."""
        ...
    
    async def answer(self, request_id: str, version: int, update: ApprovalUpdate, *, scope: Scope | None = ...) -> Written | None:
        """Apply `update` when `version` is current, as the store does."""
        ...
    
    async def pending_for(self, assignee: str | None = ..., *, scope: Scope | None = ...) -> Sequence[Request]:
        """List the pending records, as the store does."""
        ...
    
    async def for_run(self, run_id: str, *, scope: Scope | None = ...) -> Sequence[Request]:
        """List the records of one run, as the store does."""
        ...

# AuditedConversationStore (lugos.governance._runtime.audited_store)
class AuditedConversationStore(_Audited):
    """A managed conversation store whose `delete` and `prune` give audit entries."""
    def __init__(self, store: ManagedConversationStore, options: AuditOptions) -> None:
        """Wrap `store`; use `audited`."""
        ...
    
    async def load(self, conversation_id: str, last: int, *, scope: Scope | None = ...) -> Sequence[ConversationExchange]:
        """Return the last exchanges of the conversation, as the store does."""
        ...
    
    async def append(self, conversation_id: str, exchange: ConversationExchange, *, scope: Scope | None = ...) -> None:
        """Append one exchange, as the store does."""
        ...

# AuditedDesk (lugos.governance._runtime.audited_desk)
class AuditedDesk(ApprovalDesk):
    """An approval desk whose operations give audit entries; use `audited_desk`.

    It goes wherever its desk goes, and a durable desk stays durable.
    """
    def __init__(self, desk: ApprovalDesk, options: AuditOptions) -> None:
        ...
    
    def durable_run(self) -> SavePort:
        """Return the desk's save port for one new durable run."""
        ...
    
    async def record(self, events: AgentEvent | Sequence[AgentEvent], options: RecordOptions) -> tuple[ApprovalWrite, ...]:
        """Record the requests, then give an `approval.requested` entry each, the asker as actor."""
        ...
    
    async def get(self, request_id: str) -> ApprovalRecord | None:
        """Return the record as read now, as the desk does."""
        ...
    
    async def answer(self, request_id: str, input: AnswerInput) -> AnswerOutcome:
        """Answer, then give an `approval.answered` entry with the answering actor."""
        ...
    
    async def resume_options(self, run_id: str, *, agent: str | None = ...) -> ResumeReadiness:
        """Claim the run as the desk does, then give `run.claimed` or `resume.refused`.

        When the sink refuses `run.claimed`, the claim is released and `audit_failed` raised.
        """
        ...
    
    async def release(self, run_id: str, version: int) -> None:
        """Release the claim as the desk does, then give a `run.released` entry."""
        ...
    
    async def run_agent(self, run_id: str) -> str | None:
        """Return the name of the agent that recorded the run, as the desk does."""
        ...
    
    async def queue(self, assignee: str) -> tuple[ApprovalRecord, ...]:
        """Return the assignee's queue, as the desk does."""
        ...

# AuditedRunStore (lugos.governance._runtime.audited_store)
class AuditedRunStore(_Audited, Generic[Record, Write]):
    """A managed run store whose `delete` and `prune` give audit entries."""
    def __init__(self, store: ManagedRunStoreBase[Record, Write], options: AuditOptions) -> None:
        """Wrap `store`; use `audited`."""
        ...
    
    async def create(self, record: Record, *, scope: Scope | None = ...) -> Literal["ok", "conflict"]:
        """Store a new record, as the store does."""
        ...
    
    async def load(self, run_id: str, *, scope: Scope | None = ...) -> Record | None:
        """Return the run's record, as the store does."""
        ...
    
    async def acquire(self, run_id: str, version: int, lease: Lease, now: int, *, scope: Scope | None = ...) -> tuple[Literal["ok", "conflict"], Record] | None:
        """Take the run's lease, as the store does."""
        ...
    
    async def write(self, run_id: str, owner: str, version: int, update: Write, *, scope: Scope | None = ...) -> Literal["ok", "lost"]:
        """Apply `update` under a lease, as the store does."""
        ...

# ConversationStoreView (lugos.governance._runtime.scoped)
class ConversationStoreView(_View):
    """A conversation store bound to one scope: it goes wherever a `ConversationStore` goes."""
    def __init__(self, store: ManagedConversationStore, scope: Scope) -> None:
        """Bind `store` to `scope`; use `scoped`."""
        ...
    
    async def load(self, conversation_id: str, last: int) -> Sequence[ConversationExchange]:
        """Return the last `last` exchanges of the conversation under the view's scope."""
        ...
    
    async def append(self, conversation_id: str, exchange: ConversationExchange) -> None:
        """Append one exchange under the view's scope."""
        ...

# CurrentKey (lugos.governance._runtime.keys)
@dataclass(frozen=True, slots=True, kw_only=True)
class CurrentKey:
    """The key that seals, 32 raw bytes, with its id."""
    id: str
    key: bytes
    ...

# EncryptOptions (lugos.governance._runtime.encrypted)
@dataclass(frozen=True, slots=True, kw_only=True)
class EncryptOptions:
    """The options of `encrypted`.

    `keys` is the caller's key ring, read at every operation. `aead` builds the AES-256-GCM of one
    32-byte key, such as `cryptography`'s `AESGCM`; `encrypted` checks it once against two CAVP
    known-answer vectors, sealing and opening each and refusing each with a bit flipped, and raises
    `LugosConfigError` if it does not match.
    """
    keys: KeyRing
    aead: AeadFactory
    ...

# EncryptedApprovalStore (lugos.governance._runtime.encrypted)
class EncryptedApprovalStore(_Encrypted):
    """A managed approval store whose run states, inputs, answers and asks are sealed."""
    def __init__(self, store: ManagedApprovalStoreOf[JsonValue, JsonValue], options: EncryptOptions) -> None:
        """Wrap `store`; use `encrypted`."""
        ...
    
    async def save_run(self, run_id: str, state: SerializedRunState, *, scope: Scope | None = ...) -> None:
        """Store a new latest state of the run, sealed."""
        ...
    
    async def load_run(self, run_id: str, *, scope: Scope | None = ...) -> StoredRun | None:
        """Return the run's latest state, opened, or None."""
        ...
    
    async def claim_run(self, run_id: str, version: int, *, scope: Scope | None = ...) -> RunClaim | None:
        """Claim the run, as the store does; the run comes back opened."""
        ...
    
    async def put(self, record: ApprovalRecord, *, scope: Scope | None = ...) -> ApprovalWrite:
        """Store a new record, its content sealed; the stored record comes back opened."""
        ...
    
    async def get(self, request_id: str, *, scope: Scope | None = ...) -> ApprovalRecord | None:
        """Return the record of `request_id`, opened, or None."""
        ...
    
    async def answer(self, request_id: str, version: int, update: ApprovalUpdate, *, scope: Scope | None = ...) -> ApprovalWrite | None:
        """Apply `update`, its answer fields sealed; the record comes back opened."""
        ...
    
    async def pending_for(self, assignee: str | None = ..., *, scope: Scope | None = ...) -> Sequence[ApprovalRecord]:
        """List the pending records, opened."""
        ...
    
    async def for_run(self, run_id: str, *, scope: Scope | None = ...) -> Sequence[ApprovalRecord]:
        """List the records of one run, opened."""
        ...

# EncryptedConversationStore (lugos.governance._runtime.encrypted)
class EncryptedConversationStore(_Encrypted):
    """A managed conversation store whose exchanges' inputs and outputs are sealed."""
    def __init__(self, store: ManagedConversationStore, options: EncryptOptions) -> None:
        """Wrap `store`; use `encrypted`."""
        ...
    
    async def load(self, conversation_id: str, last: int, *, scope: Scope | None = ...) -> Sequence[ConversationExchange]:
        """Return the last exchanges of the conversation, opened."""
        ...
    
    async def append(self, conversation_id: str, exchange: ConversationExchange, *, scope: Scope | None = ...) -> None:
        """Append one exchange, its input and output sealed."""
        ...

# EncryptedRunStore (lugos.governance._runtime.encrypted)
class EncryptedRunStore(_Encrypted):
    """A managed run store whose states, journal outcomes and ends are sealed in its inner store."""
    def __init__(self, store: ManagedRunStoreOf[JsonValue], options: EncryptOptions) -> None:
        """Wrap `store`; use `encrypted`."""
        ...
    
    async def create(self, record: RunRecord, *, scope: Scope | None = ...) -> Literal["ok", "conflict"]:
        """Store a new record, its content sealed."""
        ...
    
    async def load(self, run_id: str, *, scope: Scope | None = ...) -> RunRecord | None:
        """Return the run's record, its content opened, or None."""
        ...
    
    async def acquire(self, run_id: str, version: int, lease: Lease, now: int, *, scope: Scope | None = ...) -> tuple[Literal["ok", "conflict"], RunRecord] | None:
        """Take the run's lease, as the store does; the record comes back opened."""
        ...
    
    async def write(self, run_id: str, owner: str, version: int, update: RunWrite, *, scope: Scope | None = ...) -> Literal["ok", "lost"]:
        """Apply `update` under a lease, sealing the state, entry and end it writes."""
        ...

# Envelope (lugos.governance._domain.keys)
class Envelope(TypedDict):
    """A sealed value: the key id in clear, the IV and the ciphertext with its tag in base64url."""
    v: Literal[1]
    kid: str
    iv: str
    ct: str
    ...

# ForgetStores (lugos.governance._runtime.forget)
@dataclass(frozen=True, slots=True, kw_only=True)
class ForgetStores:
    """The managed stores `forget` deletes from; each is optional."""
    runs: Lifecycle | None = ...
    approvals: Lifecycle | None = ...
    conversations: Lifecycle | None = ...

# Forgotten (lugos.governance._runtime.forget)
@dataclass(frozen=True, slots=True, kw_only=True)
class Forgotten:
    """The ids `forget` deleted, per kind."""
    runs: Sequence[str]
    approvals: Sequence[str]
    conversations: Sequence[str]
    ...

# KeyRing (lugos.governance._runtime.keys)
class KeyRing(Protocol):
    """The caller's keys: either method may be async. Both receive the call's scope.

    `current` gives the AES-256 key that seals, with its id; `by_id` the key that opens a value
    sealed under that id, or None. Choose keys by tenant or by key id, never by record labels.
    """
    def current(self, scope: Scope | None, /) -> CurrentKey | Awaitable[CurrentKey]:
        """Return the key that seals under `scope`, with its id."""
        ...
    
    def by_id(self, id: str, scope: Scope | None, /) -> bytes | Awaitable[bytes | None] | None:
        """Return the key of `id` under `scope`, or None when there is none."""
        ...

# Lifecycle (lugos.governance._runtime.managed)
Lifecycle: TypeAlias = LifecycleShape

# ListPage (lugos.governance._domain.stores)
ListPage: TypeAlias = PageShape

# ListQuery (lugos.governance._domain.stores)
ListQuery: TypeAlias = ListQueryShape

# ManagedApprovalStore (lugos.governance._runtime.managed)
ManagedApprovalStore: TypeAlias = ManagedApprovalStoreShape

# ManagedApprovalStoreOf
from lugos.hitl import ManagedApprovalStoreOf as ManagedApprovalStoreOf

# ManagedConversationStore (lugos.governance._runtime.managed)
class ManagedConversationStore(LifecycleShape, Protocol):
    """A conversation store that also deletes, prunes and lists, by conversation."""
    async def load(self, conversation_id: str, last: int, *, scope: ScopeShape | None = ...) -> Sequence[ConversationExchange]:
        """Return the last `last` exchanges of the conversation, in append order."""
        ...
    
    async def append(self, conversation_id: str, exchange: ConversationExchange, *, scope: ScopeShape | None = ...) -> None:
        """Append one exchange, unless the conversation holds its run already."""
        ...

# ManagedRunStore (lugos.governance._runtime.managed)
ManagedRunStore: TypeAlias = ManagedRunStoreShape

# ManagedRunStoreOf
from lugos.hitl import ManagedRunStoreOf as ManagedRunStoreOf

# PruneQuery (lugos.governance._domain.stores)
PruneQuery: TypeAlias = PruneQueryShape

# RecordLabels (lugos.governance._domain.stores)
RecordLabels: TypeAlias = LabelsShape

# RunClaimOf
from lugos.hitl import RunClaimOf as RunClaimOf

# RunRecordOf
from lugos.hitl import RunRecordOf as RunRecordOf

# RunStoreView (lugos.governance._runtime.scoped)
class RunStoreView(_View):
    """A run store bound to one scope: it goes wherever a `RunStore` goes."""
    def __init__(self, store: ManagedRunStore, scope: Scope) -> None:
        """Bind `store` to `scope`; use `scoped`."""
        ...
    
    async def create(self, record: RunRecord) -> Literal["ok", "conflict"]:
        """Store a new record under the view's scope."""
        ...
    
    async def load(self, run_id: str) -> RunRecord | None:
        """Return the run's record under the view's scope, or None."""
        ...
    
    async def acquire(self, run_id: str, version: int, lease: Lease, now: int) -> tuple[Literal["ok", "conflict"], RunRecord] | None:
        """Take the run's lease at `version` under the view's scope."""
        ...
    
    async def write(self, run_id: str, owner: str, version: int, update: RunWrite) -> Literal["ok", "lost"]:
        """Apply `update` under the lease of `owner` at `version`, under the view's scope."""
        ...

# RunWriteOf
from lugos.hitl import RunWriteOf as RunWriteOf

# Scope (lugos.governance._domain.stores)
Scope: TypeAlias = ScopeShape

# ScopedLifecycle (lugos.governance._runtime.scoped)
class ScopedLifecycle(Protocol):
    """The lifecycle methods of a view: those of its store, under the view's scope."""
    async def delete(self, id: str) -> Literal["ok", "missing"]:
        """Delete the record `id`; `missing` when there is none."""
        ...
    
    async def prune(self, query: PruneQuery) -> Sequence[str]:
        """Delete the records last written before `query["before"]`; return their ids."""
        ...
    
    async def list(self, query: ListQuery) -> ListPage:
        """Return one page of summaries ordered by `(updated_at, id)`."""
        ...

# StoreSummary (lugos.governance._domain.stores)
StoreSummary: TypeAlias = SummaryShape

# StoredRunOf
from lugos.hitl import StoredRunOf as StoredRunOf

# audit_entry_to_json (lugos.governance._domain.audit)
def audit_entry_to_json(entry: AuditEntry) -> dict[str, JsonValue]:
    """Return the reference's JSON form of an entry: camelCase keys, in the entry's order."""
    ...

# audited (lugos.governance._runtime.audited_store)
@overload
def audited(store: ManagedRunStoreBase[Record, Write], options: AuditOptions) -> AuditedRunStore[Record, Write]:
    ...

# audited_agent (lugos.governance._runtime.audited_agent)
def audited_agent(agent: AuditableAgent, options: AuditOptions) -> AuditedAgent:
    """Return an agent whose runs give audit entries.

    A resume's `run.started` and `approval.applied` entries are written before its first pull; a
    new run's `run.started` when its event arrives; then `hook.decision`, `approval.raised` and
    `run.ended`. Each entry is accepted before its event is yielded and before the next pull.
    """
    ...

# audited_desk (lugos.governance._runtime.audited_desk)
def audited_desk(desk: ApprovalDesk, options: AuditOptions) -> AuditedDesk:
    """Return `desk`, auditing each request it records, answer, claim, refusal and release.

    `approval.requested` has the asker as actor, `approval.answered` the answering actor;
    `resume_options` gives `run.claimed` or `resume.refused`. When the sink refuses `run.claimed`,
    the claim is released and `resume_options` raises `audit_failed`; the other methods raise it
    after their operation took effect.
    """
    ...

# encrypted (lugos.governance._runtime.encrypted)
@overload
def encrypted(store: ManagedRunStoreOf[JsonValue], options: EncryptOptions) -> EncryptedRunStore:
    ...

# forget (lugos.governance._runtime.forget)
async def forget(stores: ForgetStores, *, labels: RecordLabels, scope: Scope | None = ...) -> Forgotten:
    """Delete every record of `stores` whose labels include `labels`, under `scope`.

    Runs first, then approvals, then conversations. Empty `labels` raise `LugosConfigError`, so
    that a forgotten argument never erases a tenant. It is not atomic with runs in flight.
    """
    ...

# scoped (lugos.governance._runtime.scoped)
@overload
def scoped(store: ManagedRunStore, scope: Scope) -> RunStoreView:
    ...
