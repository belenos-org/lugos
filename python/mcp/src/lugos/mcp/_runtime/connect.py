# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""The connection (ADR 0010, sections 1 and 2; ADR 0024, section 4).

MCP 2026-07-28 over the caller's transport, every tool listed once and returned as a core `Tool`.
"""

import re
from collections.abc import Awaitable, Callable, Mapping
from dataclasses import dataclass
from typing import TypeAlias
from urllib.parse import urlsplit

from lugos.core import (
    AbortController,
    AbortSignal,
    Effect,
    HttpTransport,
    IdGen,
    JsonValue,
    LugosConfigError,
    LugosError,
    Tool,
    ToolContext,
    ToolError,
    random_ids,
)

from .._domain.jsonrpc import UNSUPPORTED_VERSION, VERSION, RpcError, param_headers
from .._domain.rounds import Send, next_of, start_of
from .._domain.tools import (
    Declaration,
    McpToolInfo,
    check_names,
    effect_of,
    failed,
    header_declarations,
    is_object,
    output_of,
    schema_of,
)
from .wire import Wire

Approval: TypeAlias = bool | Callable[[JsonValue, ToolContext], bool | Awaitable[bool]]
"""A tool's `needs_approval`, as `needs_approval` gives it from what the server declares."""

_RESERVED = re.compile(r"^progressToken$|^[^./]+\.(?:modelcontextprotocol|mcp)(?:\.[^/]*)?/")
"""Keys the protocol reserves in `_meta`: `progressToken`, and every key whose prefix (the dotted
labels before a `/`) has `modelcontextprotocol` or `mcp` as its second label."""


@dataclass(frozen=True, slots=True, kw_only=True)
class McpConnection:
    """The server's tools, listed once at connection, and `close`.

    `close()` ends the connection: a tool call after it fails without sending anything.
    """

    tools: tuple[Tool[JsonValue], ...]
    close: Callable[[], Awaitable[None]]


async def connect_mcp(
    *,
    url: str,
    transport: HttpTransport,
    headers: Callable[[], Mapping[str, str]] | None = None,
    prefix: str = "",
    include: Callable[[McpToolInfo], bool] | None = None,
    trust: bool | Callable[[McpToolInfo], bool] = False,
    effects: Mapping[str, Effect] | None = None,
    needs_approval: Callable[[McpToolInfo], Approval] | None = None,
    max_rounds: int = 10,
    ids: IdGen = random_ids,
    meta: Callable[[ToolContext], Mapping[str, str]] | None = None,
    signal: AbortSignal | None = None,
) -> McpConnection:
    """Connect to an MCP 2026-07-28 server through `transport` and list its tools once.

    Raises `LugosError` code `mcp_unavailable` when the server cannot be reached or does not
    speak 2026-07-28 (no other version is tried, no redirect followed), and `LugosConfigError`
    for invalid options or tool names. `headers` is read at each request; `meta` gives keys set
    in `params._meta` of each `tools/call`, every round included, and a key the protocol reserves
    fails the tool call. `signal`, when given, ends the connection's requests: once it fires,
    `connect_mcp` raises its reason, unwrapped (`timeout_signal(ms)` gives a deadline). lugos sets
    no request timeout of its own (D-57).
    """
    if type(max_rounds) is not int or max_rounds < 1:
        raise LugosConfigError(f"max_rounds must be a positive integer, not {max_rounds}")
    parts = urlsplit(url)
    if not parts.scheme or not parts.netloc:
        raise LugosConfigError(f"the MCP server URL {url} is invalid")
    wire = Wire(url, transport, headers, f"lugos-{ids.next()}:")
    connecting = signal if signal is not None else AbortController().signal
    try:
        connecting.throw_if_aborted()
        listed = await _listed(wire, connecting)
    except Exception as error:
        wire.closed = True
        connecting.throw_if_aborted()
        raise LugosError("mcp_unavailable", f"MCP server {url}: {error}") from None

    max_rounds_ = max_rounds

    async def call(
        name: str, declared: list[Declaration], input: JsonValue, ctx: ToolContext
    ) -> object:
        if wire.closed:
            return failed("Not connected")  # the SDK's text
        if not is_object(input):
            return ToolError(code="input_invalid", message="the arguments must be an object")
        step = start_of(ctx.carry, ctx.answer)
        try:
            while isinstance(step, Send):
                params: dict[str, JsonValue] = {"name": name, "arguments": input}
                if step.input_responses is not None:
                    params["inputResponses"] = step.input_responses
                if step.request_state is not None:
                    params["requestState"] = step.request_state
                keys = _meta_of(meta, ctx)
                if keys:
                    params["_meta"] = keys
                result = await wire.request(
                    "tools/call",
                    params,
                    ctx.signal,
                    id=wire.request_id(),
                    headers=param_headers(declared, input),
                )
                if result["resultType"] != "input_required":
                    return output_of(result)
                step = next_of(result, step.round, max_rounds_)
            return step
        except Exception as error:
            return failed(str(error))

    options = _Options(prefix, include, trust, dict(effects or {}), needs_approval)
    try:
        return McpConnection(tools=_tools_of(listed, options, call), close=wire.close)
    except Exception:
        wire.closed = True
        raise


_MAX_PAGES = 64
"""The SDK's `listMaxPages`: a listing still unfinished after 64 pages fails."""

Listed = list[tuple[McpToolInfo, Mapping[str, JsonValue], list[Declaration]]]


async def _listed(wire: Wire, signal: AbortSignal) -> Listed:
    """Discover the server (one corrected probe at most), then list every page of its tools."""
    corrected = False
    while True:
        try:
            found = await wire.request("server/discover", {}, signal, id=wire.probe_id())
        except RpcError as error:
            data = error.data
            supported = data.get("supported") if isinstance(data, dict) else None
            offered = isinstance(supported, list) and VERSION in supported
            if error.code != UNSUPPORTED_VERSION or not offered or corrected:
                raise
            corrected = True
            continue
        versions = found.get("supportedVersions")
        if not isinstance(versions, list) or VERSION not in versions:
            raise RpcError(f"the server does not offer protocol version {VERSION}")
        break
    tools: Listed = []
    cursor: JsonValue = None
    previous: JsonValue = None
    for _ in range(_MAX_PAGES):
        params: dict[str, JsonValue] = {} if cursor is None else {"cursor": cursor}
        page = await wire.request("tools/list", params, signal, id=wire.request_id())
        listed = page.get("tools")
        # The SDK's walk: a page repeating the previous page's tools and its own cursor ends it.
        if cursor is not None and page.get("nextCursor") == cursor and listed == previous:
            return tools
        previous = listed
        for tool in listed if isinstance(listed, list) else []:
            if not is_object(tool) or not isinstance(tool.get("name"), str):
                raise RpcError("Invalid result for tools/list: a tool without a name")
            schema = tool.get("inputSchema")
            declared = header_declarations(schema) if is_object(schema) else []
            if declared is not None:
                tools.append((_info_of(tool), tool, declared))
        cursor = page.get("nextCursor")
        if not isinstance(cursor, str):
            return tools
    raise RpcError(
        f"tools/list: exceeded listMaxPages ({_MAX_PAGES}); server pagination did not terminate"
    )


def _info_of(tool: Mapping[str, JsonValue]) -> McpToolInfo:
    title, description, annotations = (tool.get(k) for k in ("title", "description", "annotations"))
    return McpToolInfo(
        name=str(tool["name"]),
        title=title if isinstance(title, str) else None,
        description=description if isinstance(description, str) else None,
        annotations=dict(annotations) if is_object(annotations) else {},
    )


def _meta_of(
    meta: Callable[[ToolContext], Mapping[str, str]] | None, ctx: ToolContext
) -> dict[str, JsonValue]:
    """Return the caller's `meta` keys for one request, refused when the protocol reserves one."""
    keys = {} if meta is None else dict(meta(ctx))
    for key in keys:
        if _RESERVED.search(key):
            raise LugosConfigError(f"meta returns {key}, a key the MCP protocol reserves")
    return {**keys}


class _Options:
    def __init__(
        self,
        prefix: str,
        include: Callable[[McpToolInfo], bool] | None,
        trust: bool | Callable[[McpToolInfo], bool],
        effects: dict[str, Effect],
        needs_approval: Callable[[McpToolInfo], Approval] | None,
    ) -> None:
        self.prefix, self.include, self.trust = prefix, include, trust
        self.effects, self.needs_approval = effects, needs_approval


Call = Callable[[str, list[Declaration], JsonValue, ToolContext], Awaitable[object]]


def _execute(
    call: Call, name: str, declared: list[Declaration]
) -> Callable[[JsonValue, ToolContext], Awaitable[object]]:
    def execute(input: JsonValue, ctx: ToolContext) -> Awaitable[object]:
        return call(name, declared, input, ctx)

    return execute


def _tools_of(listed: Listed, options: _Options, call: Call) -> tuple[Tool[JsonValue], ...]:
    """Select, check and wrap the listed tools (ADR 0010, sections 2 and 3)."""
    names = {info.name for info, _, _ in listed}
    for name in options.effects:
        if name not in names:
            raise LugosConfigError(f'effects names "{name}", which the MCP server does not list')
    kept = [entry for entry in listed if options.include is None or options.include(entry[0])]
    check_names([options.prefix + info.name for info, _, _ in kept])
    tools: list[Tool[JsonValue]] = []
    for info, tool, declared in kept:
        trust = options.trust
        trusted = trust(info) if callable(trust) else trust
        effect, idempotent = effect_of(info, trusted, options.effects.get(info.name))
        approval = options.needs_approval(info) if options.needs_approval else False

        tools.append(
            Tool[JsonValue](
                name=options.prefix + info.name,
                description=info.description or "",
                input_schema=schema_of(info.name, tool.get("inputSchema")),
                effect=effect,
                execute=_execute(call, info.name, declared),
                idempotent=idempotent,
                needs_approval=approval,
            )
        )
    return tuple(tools)
