# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# lugos.testing: the declarations of __all__, from pyright --createstub (FR-LANG16).

# Address (lugos.testing._deny_network)
Address = tuple[object, ...] | str | bytes

# AgentWrapper (lugos.testing._run_handle_contract)
AgentWrapper: TypeAlias = Callable[[Agent], WrappedAgent]

# ApprovalRecordOf (lugos.testing._slots)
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

# ApprovalWriteOf (lugos.testing._slots)
class ApprovalWriteOf(Protocol[A_co]):
    """The outcome of `put` or `answer` over `ApprovalRecordOf[A_co]`."""
    kind: Final[Literal["ok", "conflict"]]
    record: Final[ApprovalRecordOf[A_co]]
    ...

# Cassette (lugos.testing._cassettes)
@dataclass(frozen=True, slots=True, kw_only=True)
class Cassette:
    """One recorded exchange, as written to `<dir>/<nnn>-<method>-<path>.json`."""
    request: CassetteRequest
    response: CassetteResponse
    ...

# CassetteBody (lugos.testing._cassettes)
CassetteBody: TypeAlias = str | CassetteMultipart

# CassetteFileField (lugos.testing._cassettes)
@dataclass(frozen=True, slots=True, kw_only=True)
class CassetteFileField:
    """A file of a recorded multipart body, kept as its size and SHA-256 digest, not its bytes.

    The digest is in hexadecimal groups of eight, which the secret scan does not take for a key.
    """
    name: str
    filename: str
    type: str
    size: int
    sha256: str
    ...

# CassetteFormField (lugos.testing._cassettes)
CassetteFormField: TypeAlias = CassetteTextField | CassetteFileField

# CassetteMultipart (lugos.testing._cassettes)
@dataclass(frozen=True, slots=True, kw_only=True)
class CassetteMultipart:
    """A multipart form as its parts in order, without its boundary."""
    multipart: tuple[CassetteFormField, ...]
    ...

# CassetteRequest (lugos.testing._cassettes)
@dataclass(frozen=True, slots=True, kw_only=True)
class CassetteRequest:
    """The recorded request."""
    method: str
    url: str
    headers: Mapping[str, str]
    body: CassetteBody
    ...

# CassetteResponse (lugos.testing._cassettes)
@dataclass(frozen=True, slots=True, kw_only=True)
class CassetteResponse:
    """The recorded response, its body as text."""
    status: int
    headers: Mapping[str, str]
    body: str
    ...

# CassetteTextField (lugos.testing._cassettes)
@dataclass(frozen=True, slots=True, kw_only=True)
class CassetteTextField:
    """A text field of a recorded multipart body."""
    name: str
    value: str
    ...

# ContractCase (lugos.testing._contracts)
@dataclass(frozen=True, slots=True, kw_only=True)
class ContractCase:
    """One contract case: register `run` under `name` with any test runner. It raises on failure."""
    name: str
    run: Callable[[], Awaitable[None]]
    ...

# DocumentPageShape (lugos.testing._vectors)
class DocumentPageShape(TypedDict):
    """One page of `list_documents`, and the cursor of the next page unless it is the last."""
    items: Sequence[ListedDocumentShape]
    cursor: NotRequired[str]
    ...

# FakeModel (lugos.testing._fakes)
class FakeModel:
    """A scripted `ModelPort` that also exposes every request it received, in order."""
    def __init__(self, script: Sequence[Turn], id: str) -> None:
        """Keep the script; use `fake_model`."""
        ...
    
    @property
    def id(self) -> str:
        """`provider:model`, `fake:model` by default."""
        ...
    
    @property
    def requests(self) -> Sequence[ModelRequest]:
        """The requests received, in order, the failed model call's included; a copy."""
        ...
    
    def stream(self, request: ModelRequest, signal: AbortSignal) -> AsyncIterator[ModelStreamPart]:
        """Yield the next turn as given; a model call past the script raises at once."""
        ...

# LifecycleShape (lugos.testing._managed)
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

# ListQueryShape (lugos.testing._managed)
class ListQueryShape(TypedDict):
    """`list`'s query: an integer `limit` from 1 to 1,000, an opaque `cursor`, closed filters."""
    limit: int
    cursor: NotRequired[str]
    labels: NotRequired[Mapping[str, str]]
    updated_before: NotRequired[float]
    updated_after: NotRequired[float]
    status: NotRequired[Sequence[RunStatus]]
    ...

# ListableVectorPortShape (lugos.testing._vectors)
class ListableVectorPortShape(VectorPort, Protocol):
    """A `VectorPort` that also lists its documents, declared structurally.

    This distribution cannot import `lugos.rag`, whose `ListableVectorPort` is declared the same
    way. `limit` is an integer from 1 to 1,000, another value raises `LugosConfigError` before any
    read; the cursor is opaque; the last page has none. Every document present for the whole
    paging is listed exactly once, one deleted between two pages is not listed, and the order is
    stable for unchanged documents.
    """
    async def list_documents(self, limit: int, cursor: str | None = ...) -> DocumentPageShape:
        """Return at most `limit` documents after `cursor`, with their fingerprints."""
        ...

# ListedDocumentShape (lugos.testing._vectors)
class ListedDocumentShape(TypedDict):
    """One listed document: its id and the fingerprint it was last stored with."""
    document_id: str
    fingerprint: str
    ...

# ManagedApprovalStoreBase (lugos.testing._managed)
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

# ManagedApprovalStoreOf (lugos.testing._managed)
ManagedApprovalStoreOf: TypeAlias = ManagedApprovalStoreBase[S, StoredRunOf[S], RunClaimOf[S], ApprovalRecordOf[A], ApprovalWriteOf[A]]

# ManagedApprovalStoreShape (lugos.testing._managed)
ManagedApprovalStoreShape: TypeAlias = ManagedApprovalStoreBase[SerializedRunState, StoredRun, RunClaim, ApprovalRecord, ApprovalWrite]

# ManagedConversationStoreShape (lugos.testing._managed)
class ManagedConversationStoreShape(LifecycleShape, Protocol):
    """A managed conversation store: the `ConversationStore` port under an optional scope."""
    async def load(self, conversation_id: str, last: int, *, scope: ScopeShape | None = ...) -> Sequence[ConversationExchange]:
        """Return the last `last` exchanges of the conversation, in append order."""
        ...
    
    async def append(self, conversation_id: str, exchange: ConversationExchange, *, scope: ScopeShape | None = ...) -> None:
        """Append one exchange, unless the conversation holds its run already."""
        ...

# ManagedRunStoreBase (lugos.testing._managed)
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

# ManagedRunStoreOf (lugos.testing._managed)
ManagedRunStoreOf: TypeAlias = ManagedRunStoreBase[RunRecordOf[S], RunWriteOf[S]]

# ManagedRunStoreShape (lugos.testing._managed)
ManagedRunStoreShape: TypeAlias = ManagedRunStoreBase[RunRecord, RunWrite]

# MemoryConversationStore (lugos.testing._conversations)
class MemoryConversationStore:
    """A managed `ConversationStore` held in memory; use `memory_conversation_store`."""
    def __init__(self, clock: Clock) -> None:
        """Start empty, stamping each append with `clock`."""
        ...
    
    async def load(self, conversation_id: str, last: int, *, scope: ScopeShape | None = ...) -> Sequence[ConversationExchange]:
        """Return the last `last` exchanges of the id, in append order; [] for an unknown id."""
        ...
    
    async def append(self, conversation_id: str, exchange: ConversationExchange, *, scope: ScopeShape | None = ...) -> None:
        """Append one exchange, unless the id holds an exchange with the same `run_id`."""
        ...
    
    async def delete(self, id: str, *, scope: ScopeShape | None = ...) -> Literal["ok", "missing"]:
        """Delete the conversation; `missing` when there is none."""
        ...
    
    async def prune(self, query: PruneQueryShape, *, scope: ScopeShape | None = ...) -> Sequence[str]:
        """Delete the conversations last appended to before `before`; return their ids."""
        ...
    
    async def list(self, query: ListQueryShape, *, scope: ScopeShape | None = ...) -> PageShape:
        """Return one page of conversation summaries, ordered by `(updated_at, id)`.

        Raise `LugosConfigError` for an invalid limit, cursor or time filter.
        """
        ...

# MemoryPromptSource (lugos.testing._prompts)
class MemoryPromptSource:
    """A prompt source held in memory; use `memory_prompt_source`."""
    def __init__(self, prompts: Sequence[PromptEntry]) -> None:
        """Hold `prompts`, in order."""
        ...
    
    async def get(self, ref: PromptRef, signal: AbortSignal | None = ...) -> Prompt:
        """Return the last entry listed that `ref` names."""
        ...

# ModelPortScenario (lugos.testing._contracts)
@dataclass(frozen=True, slots=True, kw_only=True)
class ModelPortScenario:
    """A fixed model call: the request to send, and a reply that satisfies every case."""
    name: Literal["text reply", "tool-call reply"]
    request: ModelRequest
    reply: tuple[ModelStreamPart, ...]
    ...

# NetworkAttempt (lugos.testing._deny_network)
@dataclass(frozen=True, slots=True, kw_only=True)
class NetworkAttempt:
    """One refused network access: the socket function, and the address it was given."""
    api: str
    target: str
    ...

# NetworkDenial (lugos.testing._deny_network)
class NetworkDenial:
    """An installed denial: the attempts it refused, and `restore` to undo it."""
    def __init__(self, allow: Sequence[str] = ...) -> None:
        """Install the refusals; use `deny_network`."""
        ...
    
    @property
    def attempts(self) -> Sequence[NetworkAttempt]:
        """The attempts this denial refused, in order; a copy."""
        ...
    
    def restore(self) -> None:
        """Put back the functions installed before this denial; a second call does nothing."""
        ...

# OfflineAsyncTestCase (lugos.testing._offline)
class OfflineAsyncTestCase(unittest.IsolatedAsyncioTestCase):
    """The base of an asynchronous lugos test case, over `IsolatedAsyncioTestCase`."""
    def setUp(self) -> None:
        """Install the suite-wide denial if no denial is installed yet."""
        ...
    
    def tearDown(self) -> None:
        """Fail if the test left a refused network attempt in the suite-wide denial."""
        ...

# OfflineTestCase (lugos.testing._offline)
class OfflineTestCase(unittest.TestCase):
    """The base of a synchronous lugos test case."""
    def setUp(self) -> None:
        """Install the suite-wide denial if no denial is installed yet."""
        ...
    
    def tearDown(self) -> None:
        """Fail if the test left a refused network attempt in the suite-wide denial."""
        ...

# PageShape (lugos.testing._managed)
class PageShape(TypedDict):
    """One page of `list`: its summaries, and the cursor of the next page unless it is the last."""
    items: Sequence[SummaryShape]
    cursor: NotRequired[str]
    ...

# Prompt (lugos.testing._prompts)
@dataclass(frozen=True, slots=True, kw_only=True)
class Prompt:
    """A fetched prompt: always a concrete version, and the label it was fetched by, if any."""
    name: str
    version: str
    text: str
    label: str | None = ...

# PromptEntry (lugos.testing._prompts)
@dataclass(frozen=True, slots=True, kw_only=True)
class PromptEntry:
    """One prompt of a fixture: a version of a name, and the labels that point to it."""
    name: str
    version: str
    text: str
    labels: Sequence[str] = ...

# PromptRef (lugos.testing._prompts)
@dataclass(frozen=True, slots=True, kw_only=True)
class PromptRef:
    """A reference to a prompt: a bare name, or a name with a `version` or with a `label`."""
    name: str
    version: str | None = ...
    label: str | None = ...

# PromptSourceShape (lugos.testing._prompts)
class PromptSourceShape(Protocol):
    """A prompt source: resolves a reference to a concrete version of a prompt."""
    async def get(self, ref: PromptRef, signal: AbortSignal | None = ...) -> Prompt:
        """Return the prompt `ref` names; raise `LugosError` coded `prompt_not_found` if none."""
        ...

# PruneQueryShape (lugos.testing._managed)
class PruneQueryShape(TypedDict):
    """`prune`'s query: units last written before a finite `before`, at most `limit` of them."""
    before: float
    limit: NotRequired[int]
    status: NotRequired[Sequence[Literal["ended", "interrupted"]]]
    ...

# RunClaimOf (lugos.testing._slots)
class RunClaimOf(Protocol[S_co]):
    """The outcome of `claim_run` over `StoredRunOf[S_co]`."""
    kind: Final[Literal["ok", "conflict"]]
    run: Final[StoredRunOf[S_co]]
    ...

# RunRecordOf (lugos.testing._slots)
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

# RunWriteOf (lugos.testing._slots)
class RunWriteOf(Protocol[S_co]):
    """`RunWrite` with a state slot of type `S_co`: None keeps the state."""
    expires_at: Final[int | None]
    state: Final[S_co | None]
    status: Final[RunStatus | None]
    end: Final[RunEnd | None]
    entry: Final[JournalEntry | None]
    ...

# ScopeShape (lugos.testing._managed)
class ScopeShape(TypedDict, total=False):
    """A managed store method's scope: `tenant` partitions every method, absent included."""
    tenant: str
    labels: Mapping[str, str]
    ...

# SeededRandom (lugos.testing._random)
class SeededRandom:
    """A deterministic sequence of pseudo-random draws."""
    def __init__(self, seed: int) -> None:
        """Start the sequence of `seed`."""
        ...
    
    def next(self) -> float:
        """Return a float in [0, 1)."""
        ...
    
    def int(self, low: int, high: int) -> int:
        """Return an integer in [low, high]."""
        ...
    
    def pick(self, items: Sequence[_T]) -> _T:
        """Return one element of a non-empty sequence; raise `ValueError` on an empty one."""
        ...

# StoredRunOf (lugos.testing._slots)
class StoredRunOf(Protocol[S_co]):
    """`StoredRun` with a state slot of type `S_co`, a dataclass."""
    __dataclass_fields__: ClassVar[dict[str, Field[object]]]
    state: Final[S_co]
    version: Final[int]
    claimed: Final[bool]
    ...

# SummaryShape (lugos.testing._managed)
class SummaryShape(TypedDict):
    """One listed unit: its id, last write time and labels, and a run's status."""
    id: str
    updated_at: int
    labels: Mapping[str, str]
    status: NotRequired[RunStatus]
    ...

# Turn (lugos.testing._fakes)
Turn: TypeAlias = Sequence[ModelStreamPart]

# WrappedAgent (lugos.testing._run_handle_contract)
class WrappedAgent(Protocol):
    """What a wrapper returns: an object that runs like an `Agent`."""
    @property
    def name(self) -> str:
        """The agent's name."""
        ...
    
    def run(self, input: str | None = ..., *, signal: AbortSignal | None = ..., model: ModelPort | None = ...) -> RunHandle:
        """Start a run; nothing happens until its handle is iterated or awaited."""
        ...

# approval_store_contract (lugos.testing._store_contracts)
def approval_store_contract(make_store: Callable[[], ApprovalStore | Awaitable[ApprovalStore]]) -> list[ContractCase]:
    """Return the `ApprovalStore` contract cases.

    `make_store()` returns a fresh, empty store; each case calls it once. Expiry is not the
    store's: it lists a pending record whatever its `expires_at`. The case names are the
    reference's, port method names included, so that reports match across languages.
    """
    ...

# approval_store_lifecycle_contract (lugos.testing._lifecycle_contracts)
def approval_store_lifecycle_contract(make_store: Callable[[Clock], ManagedApprovalStoreShape | Awaitable[ManagedApprovalStoreShape]]) -> list[ContractCase]:
    """Return the lifecycle cases of a managed approval store.

    Its unit is a run id: its stored run and every approval record of the run. `make_store(clock)`
    as for `run_store_lifecycle_contract`.
    """
    ...

# canonical (lugos.testing._canonical)
def canonical(value: JsonValue) -> str:
    """Return the RFC 8785 text of a JSON value.

    An integer is written as the double JavaScript would hold, so `10**21` is `1e+21`; a
    non-finite number raises `ValueError`, as it has no JSON text.
    """
    ...

# cassette_from_json (lugos.testing._cassettes)
def cassette_from_json(value: JsonValue) -> Cassette:
    """Read a cassette; raise `LugosError` with the code `wire_invalid` if it is not one (D-2)."""
    ...

# cassette_to_json (lugos.testing._cassettes)
def cassette_to_json(cassette: Cassette) -> dict[str, JsonValue]:
    """Return the reference's JSON form of a cassette."""
    ...

# conversation_store_contract (lugos.testing._store_contracts)
def conversation_store_contract(make_store: Callable[[], ConversationStore | Awaitable[ConversationStore]]) -> list[ContractCase]:
    """Return the `ConversationStore` contract cases.

    `make_store()` returns a fresh, empty store; each case calls it once. `last` is always a
    positive integer, as the core passes it.
    """
    ...

# conversation_store_lifecycle_contract (lugos.testing._lifecycle_contracts)
def conversation_store_lifecycle_contract(make_store: Callable[[Clock], ManagedConversationStoreShape | Awaitable[ManagedConversationStoreShape]]) -> list[ContractCase]:
    """Return the lifecycle cases of a managed conversation store, whose unit is a conversation.

    `make_store(clock)` as for `run_store_lifecycle_contract`.
    """
    ...

# deny_network (lugos.testing._deny_network)
def deny_network(allow: Sequence[str] = ...) -> NetworkDenial:
    """Replace the socket functions with stand-ins that record each attempt and refuse it.

    `socket.socket.connect`, `connect_ex`, `sendto` and `sendmsg` (with an address),
    `socket.create_connection` and `socket.getaddrinfo` are replaced, so that `asyncio` connections
    are refused too. Denials stack: `restore()` puts back whatever was installed before, so
    restore them in reverse order. An attempt whose target (`host:port`, as `NetworkAttempt`
    writes it) is in `allow` is neither refused nor recorded: it reaches the functions as they
    stood before any denial, as a loopback server started by a test needs (ADR 0018, section 6).
    """
    ...

# fake_model (lugos.testing._fakes)
def fake_model(script: Sequence[Turn], id: str = ...) -> FakeModel:
    """Return a model port that answers each model call with the next turn of `script`, as given.

    It neither validates nor repairs a turn. Once the call's signal has fired, iteration raises
    `signal.reason`, unwrapped, and yields nothing more.
    """
    ...

# find_key_like (lugos.testing._cassettes)
def find_key_like(text: str) -> list[str]:
    """Return the key-like strings in `text`.

    They are bearer tokens, `sk-` keys, UUID-shaped keys, and long hexadecimal or base64 strings.
    """
    ...

# fixed_clock (lugos.testing._fakes)
def fixed_clock(start: int, step: int = ...) -> Clock:
    """Return a clock whose `now()` returns `start`, then advances by `step` milliseconds."""
    ...

# hash_embedder (lugos.testing._vectors)
def hash_embedder(dimensions: int, id: str | None = ...) -> EmbeddingPort:
    """Return an `EmbeddingPort` that hashes each token of a text into one of `dimensions` buckets.

    Each token adds 1 or -1, the sign taken from its hash, and the result is L2-normalised. Texts
    sharing tokens get close vectors, whatever their case and punctuation; a text without tokens
    gets a zero vector. No model, no network: the same text always gives the same vector. `id`
    defaults to `hash:<dimensions>`. Raises `LugosConfigError` unless `dimensions` is a positive
    integer.
    """
    ...

# listable_vector_port_contract (lugos.testing._vector_contract)
def listable_vector_port_contract(make_port: Callable[[], ListableVectorPortShape | Awaitable[ListableVectorPortShape]]) -> list[ContractCase]:
    """Return the listable vector port contract cases (ADR 0020, section 7).

    Each case stores seven documents, `d` twice, and pages through them with `limit` 2 (one case
    with 1, then 3); after the first page it deletes the last document listed, which the cursor
    may name, and one not listed yet. Every other document is listed exactly once, with the
    fingerprint it was last stored with, and the one deleted before its page is not. A page holds
    at most `limit` documents, every page but the last has a cursor, and a limit of 0, 1,001 or
    1.5 raises `config_invalid`, on an empty port and on a full one. `make_port()` returns a
    fresh, empty port of 3-dimensional vectors; each case calls it once.
    """
    ...

# memory_conversation_store (lugos.testing._conversations)
def memory_conversation_store(clock: Clock | None = ...) -> MemoryConversationStore:
    """Return an empty in-memory `ConversationStore`.

    `load` returns the last `last` exchanges of the id (a positive integer, as the core passes it)
    in append order, and [] for an unknown id; `append` stores nothing when the id already holds
    an exchange with the same `run_id`. It is also a managed store: every method takes a keyword
    `scope` whose tenant is a partition of its own, the unscoped one included; `delete`, `prune`
    and `list` act on conversations, and a conversation's `updated_at` is the time of its last
    append, read from `clock` (0 when no clock is given).
    """
    ...

# memory_prompt_source (lugos.testing._prompts)
def memory_prompt_source(prompts: Sequence[PromptEntry]) -> MemoryPromptSource:
    """Return a prompt source held in memory, over `PromptEntry` values.

    A bare name resolves to the last entry listed for it, a label to the last entry listing it. A
    missing name, version or label raises a `LugosError` coded `prompt_not_found`; a version and a
    label together raise `LugosConfigError`; an aborted `signal` raises its reason, unwrapped.
    """
    ...

# memory_vector_port (lugos.testing._vectors)
def memory_vector_port() -> ListableVectorPortShape:
    """Return a `ListableVectorPortShape` held in memory.

    `query` keeps the records whose metadata satisfies the filter, as `matches_filter` defines it,
    scores them by cosine similarity (0 against a zero vector), and returns at most `top_k`, by
    similarity descending, equal similarities by `id`. A query vector of another size than a
    stored one raises `ValueError`. `list_documents` lists in ascending order of document id by
    Unicode code point; the cursor is the last id listed.
    """
    ...

# model_port_contract (lugos.testing._contracts)
def model_port_contract(make_port: Callable[[ModelPortScenario], ModelPort]) -> list[ContractCase]:
    """Return the `ModelPort` contract cases.

    `make_port(scenario)` returns a fresh port that answers that scenario's request:
    `fake_model([scenario.reply])`, or a provider over cassettes recorded for `scenario.request`.
    Each case calls it once.
    """
    ...

# model_port_scenarios (lugos.testing._contracts)
model_port_scenarios: tuple[ModelPortScenario, ...] = ...

# opaque_field_contract (lugos.testing._opaque_contract)
def opaque_field_contract(*, runs: _Runs | None = ..., approvals: _Approvals | None = ...) -> list[ContractCase]:
    """Return the opaque-field cases of the stores given, each store built fresh by its factory.

    A store whose state and ask slots are `JsonValue` keeps any JSON there, an envelope object or
    a string, equal after a JSON round trip, through `create`, `write` and `load` (`runs`), and
    `save_run`, `load_run`, `claim_run`, `put`, `get` and `answer` (`approvals`). An adapter that
    rebuilds a state from typed columns fails, and cannot be the inner store of an encrypting
    wrapper.
    """
    ...

# prompt_source_contract (lugos.testing._prompt_contract)
def prompt_source_contract(make: Callable[[Sequence[PromptEntry]], PromptSourceShape | Awaitable[PromptSourceShape]]) -> list[ContractCase]:
    """Return the prompt source contract cases.

    `make(prompts)` returns a fresh source holding exactly `prompts`; each case calls it once.
    """
    ...

# record_replay (lugos.testing._cassettes)
def record_replay(dir: str | Path, mode: Literal["replay", "record"], *, transport: HttpTransport | None = ..., redact_headers: Sequence[str] = ...) -> HttpTransport:
    """Return an `HttpTransport` backed by the cassettes in `dir`, one JSON file per exchange.

    Replay serves the first unused cassette whose method, URL and normalized body match, and
    raises when none does. A multipart body matches part by part, whatever its boundary, and a
    file part by its name, media type, size and SHA-256 digest; its bytes are never written.
    Record sends through `transport`, which it requires, and writes each exchange with the secret
    headers (`authorization`, `api-key`, token and cookie headers, and `redact_headers`, without
    case) and key-like values redacted, in requests and responses.
    """
    ...

# run_handle_contract (lugos.testing._run_handle_contract)
def run_handle_contract(wrap: AgentWrapper) -> list[ContractCase]:
    """Return the run-handle contract cases.

    `wrap(agent)` returns the wrapper under test around `agent`, an agent of the contract's own on
    a scripted model; each case wraps fresh agents. Closing an iteration early is `aclose()`.
    """
    ...

# run_store_contract (lugos.testing._store_contracts)
def run_store_contract(make_store: Callable[[], RunStore | Awaitable[RunStore]]) -> list[ContractCase]:
    """Return the `RunStore` contract cases.

    `make_store()` returns a fresh, empty store; each case calls it once. Every loaded record must
    equal itself after a JSON round trip; journal order is free.
    """
    ...

# run_store_lifecycle_contract (lugos.testing._lifecycle_contracts)
def run_store_lifecycle_contract(make_store: Callable[[Clock], ManagedRunStoreShape | Awaitable[ManagedRunStoreShape]]) -> list[ContractCase]:
    """Return the lifecycle cases of a managed run store.

    `make_store(clock)` returns a fresh, empty store whose `updated_at` reads `clock`; each case
    calls it once and moves the clock.
    """
    ...

# seeded_random (lugos.testing._random)
def seeded_random(seed: int) -> SeededRandom:
    """Return a generator whose draws depend only on `seed`: the same seed gives the same draws."""
    ...

# sequential_ids (lugos.testing._ids)
def sequential_ids(prefix: str = ...) -> IdGen:
    """Ids `<prefix>1`, `<prefix>2`, … in every language."""
    ...

# vector_port_contract (lugos.testing._vector_contract)
def vector_port_contract(make_port: Callable[[], VectorPort | Awaitable[VectorPort]]) -> list[ContractCase]:
    """Return the `VectorPort` contract cases.

    `make_port()` returns a fresh, empty port of 3-dimensional vectors; each case calls it once.
    A case that checks atomicity starts `replace_document` as a task and lets it run up to its
    first suspension before it queries, as the reference's call runs up to its first `await`.
    """
    ...
