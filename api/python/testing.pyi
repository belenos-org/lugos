# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# lugos.testing: the declarations of __all__, from pyright --createstub (FR-LANG16).

# Address (lugos.testing._deny_network)
Address = tuple[object, ...] | str | bytes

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

# Turn (lugos.testing._fakes)
Turn: TypeAlias = Sequence[ModelStreamPart]

# approval_store_contract (lugos.testing._store_contracts)
def approval_store_contract(make_store: Callable[[], ApprovalStore | Awaitable[ApprovalStore]]) -> list[ContractCase]:
    """Return the `ApprovalStore` contract cases.

    `make_store()` returns a fresh, empty store; each case calls it once. Expiry is not the
    store's: it lists a pending record whatever its `expires_at`. The case names are the
    reference's, port method names included, so that reports match across languages.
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

# memory_vector_port (lugos.testing._vectors)
def memory_vector_port() -> VectorPort:
    """Return a `VectorPort` held in memory.

    `query` keeps the records whose metadata satisfies the filter, as `matches_filter` defines it,
    scores them by cosine similarity (0 against a zero vector), and returns at most `top_k`, by
    similarity descending, equal similarities by `id`. A query vector of another size than a
    stored one raises `ValueError`.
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

# run_store_contract (lugos.testing._store_contracts)
def run_store_contract(make_store: Callable[[], RunStore | Awaitable[RunStore]]) -> list[ContractCase]:
    """Return the `RunStore` contract cases.

    `make_store()` returns a fresh, empty store; each case calls it once. Every loaded record must
    equal itself after a JSON round trip; journal order is free.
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
