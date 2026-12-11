# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""The connection (ADR 0011, sections 6 to 9; ADR 0024, section 4).

A2A 1.0 over JSON-RPC, written on the wire through the caller's `HttpTransport` only: the card
read once, and the remote agent as one tool whose every call is one blocking `SendMessage`.
"""

import json
from collections.abc import AsyncGenerator, Awaitable, Callable, Mapping, Sequence
from dataclasses import dataclass
from urllib.parse import urljoin, urlunsplit

from lugos.core import (
    AbortController,
    AbortSignal,
    Effect,
    HttpRequest,
    HttpTransport,
    JsonValue,
    LugosConfigError,
    LugosError,
    Tool,
    ToolContext,
    ToolElicitation,
    ToolError,
)

from .._domain.card import (
    A2aCardInfo,
    JsonRecord,
    check_name,
    check_origin,
    describe,
    is_origin,
    read_card,
    split,
    unavailable,
)
from .._domain.jsonrpc import (
    A2A_VERSION,
    WireError,
    message_of,
    read_reply,
    redirect,
    send_message,
)
from .._domain.reply import failed, message_value, task_outcome
from .._domain.rounds import start_of


@dataclass(frozen=True, slots=True, kw_only=True)
class A2aConnection:
    """The remote agent as one tool, and what its card declares, read once at connection."""

    tool: Tool[JsonValue]
    card: A2aCardInfo


RESERVED = ("a2a-version", "content-type")
"""Headers lugos sets; a caller's value would contradict them (ADR 0011, section 6)."""

INPUT_SCHEMA: JsonRecord = {
    "type": "object",
    "properties": {
        "message": {"type": "string", "description": "The message to send to the remote agent"}
    },
    "required": ["message"],
    "additionalProperties": False,
}

Headers = Callable[[], Mapping[str, str]]


def _headers(own: Mapping[str, str], read: Headers | None) -> dict[str, str]:
    """Return lugos's headers with the caller's, read now and checked; the caller's win."""
    merged = dict(own)
    given: Mapping[str, str] = read() if read is not None else {}
    for name, value in given.items():
        if name.lower() in RESERVED:
            raise LugosConfigError(f"headers returns {name}, which lugos sets itself")
        for same in [key for key in merged if key.lower() == name.lower()]:
            del merged[same]
        merged[name] = value
    return merged


async def _exchange(
    transport: HttpTransport, request: HttpRequest, signal: AbortSignal
) -> tuple[int, str]:
    """Send `request`; return the status and the body's text. A redirect is refused (D-50)."""
    response = await transport.send(request, signal)
    if 300 <= response.status < 400:
        body = response.body
        if isinstance(body, AsyncGenerator):
            await body.aclose()
        raise redirect(request.method, request.url, response.status)
    body = b"".join([chunk async for chunk in response.body])
    return response.status, body.decode("utf-8", errors="replace")


async def connect_a2a(
    *,
    url: str,
    transport: HttpTransport,
    headers: Headers | None = None,
    name: str | None = None,
    origins: Sequence[str] = (),
    effect: Effect = "external",
    needs_approval: bool | Callable[[JsonValue, ToolContext], bool | Awaitable[bool]] | None = None,
    max_rounds: int = 10,
    signal: AbortSignal | None = None,
) -> A2aConnection:
    """Connect to an A2A 1.0 agent over JSON-RPC: read its card once and return one tool for it.

    The card is read at `<url>/.well-known/agent-card.json`; `headers` is read at each request,
    the card's included. Raises `LugosError` with the code `a2a_unavailable` when the card cannot
    be read or is not usable, and `LugosConfigError` for invalid options, names, headers or an
    endpoint on an origin neither `url`'s nor listed in `origins`. Every request goes through
    `transport`, and a redirect is never followed. `signal`, when given, ends the card's request:
    once it fires, `connect_a2a` raises its reason, unwrapped (`timeout_signal(ms)` gives a
    deadline). lugos sets no request timeout of its own (D-57).
    """
    parts = split(url)
    if parts is None:
        raise LugosConfigError(f"the A2A agent URL {url} is invalid")
    if not callable(getattr(transport, "send", None)):
        raise LugosConfigError("connect_a2a needs the caller’s transport")  # noqa: RUF001
    bad = next((entry for entry in origins if not is_origin(entry)), None)
    if bad is not None:
        raise LugosConfigError(f'origins holds "{bad}", which is not an origin')
    if type(max_rounds) is not int or max_rounds < 1:
        raise LugosConfigError(f"maxRounds must be a positive integer, not {max_rounds}")
    # The card is read under the URL's path, whatever its last segment (ADR 0011, section 7).
    folder = parts.path if parts.path.endswith("/") else f"{parts.path}/"
    base = urlunsplit(parts._replace(path=folder))
    at = urljoin(base, ".well-known/agent-card.json")
    reading = signal if signal is not None else AbortController().signal
    reading.throw_if_aborted()
    try:
        own = {"A2A-Version": A2A_VERSION}
        request = HttpRequest(url=at, headers=_headers(own, headers))
        status, text = await _exchange(transport, request, reading)
        if not 200 <= status < 300:
            raise WireError(f"Error: Failed to fetch Agent Card from {at}: {status}")
        raw: JsonValue = json.loads(text)
    except LugosError:
        raise
    except Exception as error:
        reading.throw_if_aborted()
        raise unavailable(
            f"the agent card under {base} cannot be read: {message_of(error)}"
        ) from None
    card = read_card(raw, base)
    check_origin(card.endpoint.url, parts, origins)
    tool_name = check_name(card.name if name is None else name)
    endpoint, tenant = card.endpoint.url, card.endpoint.tenant
    ids = [0]

    async def execute(
        input: JsonValue, ctx: ToolContext
    ) -> JsonValue | ToolError | ToolElicitation:
        send = start_of(input, ctx.carry, ctx.answer)
        if isinstance(send, ToolError):
            return send
        message: JsonRecord = {
            "messageId": f"{ctx.idempotency_key}:{send.round}",
            "role": "ROLE_USER",
            "parts": [{"text": send.text}],
        }
        if send.task_id is not None and send.context_id is not None:
            message |= {"taskId": send.task_id, "contextId": send.context_id}
        ctx.signal.throw_if_aborted()
        try:
            ids[0] += 1
            own = {"Content-Type": "application/json", "Accept": "application/json"}
            request = HttpRequest(
                url=endpoint,
                method="POST",
                headers=_headers(own | {"A2A-Version": A2A_VERSION}, headers),
                body=send_message(ids[0], message, tenant),
            )
            status, text = await _exchange(transport, request, ctx.signal)
            kind, reply = read_reply(status, text, ids[0])
            if kind == "message":
                return message_value(reply)
            return task_outcome(reply, name=tool_name, round=send.round, max_rounds=max_rounds)
        except Exception as error:
            ctx.signal.throw_if_aborted()
            return failed(f"the remote agent {tool_name}: {message_of(error)}")

    tool: Tool[JsonValue] = Tool(
        name=tool_name,
        description=describe(card),
        input_schema=INPUT_SCHEMA,
        effect=effect,
        execute=execute,
        needs_approval=False if needs_approval is None else needs_approval,
    )
    return A2aConnection(tool=tool, card=card)
