# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# lugos.a2a: the declarations of __all__, from pyright --createstub (FR-LANG16).

# A2aCardInfo (lugos.a2a._domain.card)
@dataclass(frozen=True, slots=True, kw_only=True)
class A2aCardInfo:
    """What the remote agent's card declares, as lugos read it at connection."""
    name: str
    endpoint: A2aEndpoint
    skills: tuple[A2aSkill, ...] = ...
    description: str | None = ...
    version: str | None = ...

# A2aConnection (lugos.a2a._runtime.connect)
@dataclass(frozen=True, slots=True, kw_only=True)
class A2aConnection:
    """The remote agent as one tool, and what its card declares, read once at connection."""
    tool: Tool[JsonValue]
    card: A2aCardInfo
    ...

# A2aEndpoint (lugos.a2a._domain.card)
@dataclass(frozen=True, slots=True, kw_only=True)
class A2aEndpoint:
    """The JSON-RPC 1.0 interface lugos selected: every message goes there."""
    url: str
    protocol_version: str
    tenant: str | None = ...

# A2aSkill (lugos.a2a._domain.card)
@dataclass(frozen=True, slots=True, kw_only=True)
class A2aSkill:
    """One skill of the card, as untrusted text."""
    name: str
    description: str | None = ...

# connect_a2a (lugos.a2a._runtime.connect)
async def connect_a2a(*, url: str, transport: HttpTransport, headers: Headers | None = ..., name: str | None = ..., origins: Sequence[str] = ..., effect: Effect = ..., needs_approval: bool | Callable[[JsonValue, ToolContext], bool | Awaitable[bool]] | None = ..., max_rounds: int = ..., signal: AbortSignal | None = ...) -> A2aConnection:
    """Connect to an A2A 1.0 agent over JSON-RPC: read its card once and return one tool for it.

    The card is read at `<url>/.well-known/agent-card.json`; `headers` is read at each request,
    the card's included. Raises `LugosError` with the code `a2a_unavailable` when the card cannot
    be read or is not usable, and `LugosConfigError` for invalid options, names, headers or an
    endpoint on an origin neither `url`'s nor listed in `origins`. Every request goes through
    `transport`, and a redirect is never followed. `signal`, when given, ends the card's request:
    once it fires, `connect_a2a` raises its reason, unwrapped (`timeout_signal(ms)` gives a
    deadline). lugos sets no request timeout of its own (D-57).
    """
    ...
