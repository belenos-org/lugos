# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# lugos.mcp: the declarations of __all__, from pyright --createstub (FR-LANG16).

# McpConnection (lugos.mcp._runtime.connect)
@dataclass(frozen=True, slots=True, kw_only=True)
class McpConnection:
    """The server's tools, listed once at connection, and `close`.

    `close()` ends the connection: a tool call after it fails without sending anything.
    """
    tools: tuple[Tool[JsonValue], ...]
    close: Callable[[], Awaitable[None]]
    ...

# McpToolInfo (lugos.mcp._domain.tools)
@dataclass(frozen=True, slots=True, kw_only=True)
class McpToolInfo:
    """What the server declares about one of its tools: the caller's options decide on it.

    `name` is the tool's name on the server, without the prefix. `annotations` holds the server's
    hints as it sent them (`readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint`,
    `title`), empty when it declares none: untrusted unless the caller trusts the server.
    """
    name: str
    title: str | None = ...
    description: str | None = ...
    annotations: Mapping[str, JsonValue] = ...

# connect_mcp (lugos.mcp._runtime.connect)
async def connect_mcp(*, url: str, transport: HttpTransport, headers: Callable[[], Mapping[str, str]] | None = ..., prefix: str = ..., include: Callable[[McpToolInfo], bool] | None = ..., trust: bool | Callable[[McpToolInfo], bool] = ..., effects: Mapping[str, Effect] | None = ..., needs_approval: Callable[[McpToolInfo], Approval] | None = ..., max_rounds: int = ..., ids: IdGen = ..., meta: Callable[[ToolContext], Mapping[str, str]] | None = ..., signal: AbortSignal | None = ...) -> McpConnection:
    """Connect to an MCP 2026-07-28 server through `transport` and list its tools once.

    Raises `LugosError` code `mcp_unavailable` when the server cannot be reached or does not
    speak 2026-07-28 (no other version is tried, no redirect followed), and `LugosConfigError`
    for invalid options or tool names. `headers` is read at each request; `meta` gives keys set
    in `params._meta` of each `tools/call`, every round included, and a key the protocol reserves
    fails the tool call. `signal`, when given, ends the connection's requests: once it fires,
    `connect_mcp` raises its reason, unwrapped (`timeout_signal(ms)` gives a deadline). lugos sets
    no request timeout of its own (D-57).
    """
    ...
