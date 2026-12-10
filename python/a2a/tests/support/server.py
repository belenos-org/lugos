# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""The in-process A2A server of the tests, the reference's `test/support/server.ts`.

The reference puts the official SDK's server (`@a2a-js/sdk` 1.3.0: its request handler, task
store and JSON-RPC transport) behind a `Request => Response` adapter. Python has no such server
without a dependency (ADR 0024, section 8), so this module answers a blocking JSON-RPC
`SendMessage` as that server does for the tests' executor: the card at the well-known path, the
content-type and version checks, a task store, a direct message or a task as the result, and the
SDK's JSON-RPC errors. Task and context ids are sequential UUIDs, as the generator of the shared
fixtures makes the SDK's. The wire itself is judged against the reference's recorded exchanges
(`tests/conformance/test_exchanges.py`), not against this server.
"""

import json
from collections.abc import AsyncIterator, Awaitable, Callable, Mapping
from dataclasses import dataclass, field
from urllib.parse import urljoin, urlsplit, urlunsplit

from lugos.core import AbortSignal, HttpRequest, HttpResponse, JsonValue

Handler = Callable[[HttpRequest, AbortSignal], Awaitable[HttpResponse]]
"""What the test transport calls: a server, or a hand-written wire fixture."""

JsonObject = dict[str, JsonValue]

AGENT_URL = "http://agent.test"
"""The agent's base URL; `.test` never resolves, and nothing but a handler answers it."""
AGENT_CARD_PATH = ".well-known/agent-card.json"
CARD_URL = f"{AGENT_URL}/{AGENT_CARD_PATH}"
"""Where the card is read, for the base URL `AGENT_URL`."""
RPC_URL = f"{AGENT_URL}/a2a"
"""The JSON-RPC endpoint the default card declares."""
TIMESTAMP = "2026-12-02T10:00:00Z"
"""A status timestamp fixed for every test, so that nothing depends on the clock."""


def is_record(value: object) -> bool:
    """Whether `value` is a JSON object."""
    return isinstance(value, dict)


def as_object(value: JsonValue) -> JsonObject:
    """Return `value` as a JSON object, or an empty one."""
    return value if isinstance(value, dict) else {}


def header(headers: Mapping[str, str], name: str) -> str | None:
    """Return the value of the header `name`, compared without case."""
    return next((value for key, value in headers.items() if key.lower() == name.lower()), None)


async def _once(data: bytes) -> AsyncIterator[bytes]:
    if data:
        yield data


def respond(
    status: int, body: JsonValue | str | None, content_type: str = "application/json"
) -> HttpResponse:
    """Return a response: `body` as JSON text, as it is when a string, or empty when None."""
    text = "" if body is None else body if isinstance(body, str) else json.dumps(body)
    headers = {"content-type": content_type} if body is not None else {}
    return HttpResponse(status=status, headers=headers, body=_once(text.encode()))


def json_rpc_interface(
    url: str = RPC_URL, protocol_version: str = "1.0", extra: JsonObject | None = None
) -> JsonObject:
    """Return one `AgentInterface` of a card."""
    return {"url": url, "protocolBinding": "JSONRPC", "protocolVersion": protocol_version} | (
        extra or {}
    )


def agent_card(overrides: JsonObject | None = None) -> JsonObject:
    """Return the test agent's card (FR-A2A1); `overrides` replaces top-level fields."""
    card: JsonObject = {
        "name": "Weather Agent",
        "description": "Answers questions about the weather.",
        "version": "1.2.0",
        "supportedInterfaces": [json_rpc_interface()],
        "capabilities": {"streaming": False, "pushNotifications": False},
        "defaultInputModes": ["text/plain"],
        "defaultOutputModes": ["text/plain", "application/json"],
        "skills": [
            {
                "id": "forecast",
                "name": "Forecast",
                "description": "Gives the forecast for a city.",
                "tags": ["weather"],
            },
            {
                "id": "alerts",
                "name": "Alerts",
                "description": "Lists the weather alerts of a region.",
                "tags": ["weather"],
            },
        ],
    }
    return card | (overrides or {})


def card_url(base: str) -> str:
    """Return the path the card is served at, under `base` (ADR 0011, section 7)."""
    scheme, netloc, path, query, fragment = urlsplit(base)
    folder = path if path.endswith("/") else f"{path}/"
    return urljoin(urlunsplit((scheme, netloc, folder, query, fragment)), AGENT_CARD_PATH)


def _interfaces(card: JsonObject) -> list[JsonObject]:
    entries = card.get("supportedInterfaces")
    return [as_object(entry) for entry in entries] if isinstance(entries, list) else []


def _minor(version: str) -> str:
    return ".".join(version.split(".")[:2])


@dataclass(slots=True)
class RequestContext:
    """What the executor receives for one message, as the SDK's `RequestContext`."""

    task_id: str
    context_id: str
    user_message: JsonObject
    task: JsonObject | None
    tenant: str | None


@dataclass(slots=True)
class Bus:
    """The events the executor publishes for one message, as the SDK's event bus."""

    message: JsonObject | None = None
    task: JsonObject | None = None
    statuses: list[JsonObject] = field(default_factory=lambda: [])
    artifacts: list[JsonObject] = field(default_factory=lambda: [])


class Executor:
    """The agent logic behind the server, as the SDK's `AgentExecutor`."""

    async def execute(self, ctx: RequestContext, bus: Bus) -> None:
        """Publish the events of one message."""
        raise NotImplementedError


ERRORS = {"TaskNotFoundError": -32001, "ContentTypeNotSupportedError": -32005}


class Uuids:
    """Sequential UUIDs, `00000000-0000-4000-8000-<n>`, as the generator makes the SDK's."""

    def __init__(self) -> None:
        """Start at 1."""
        self.count = 0

    def __call__(self) -> str:
        """Return the next id."""
        self.count += 1
        return f"00000000-0000-4000-8000-{self.count:012x}"


def a2a_server(
    card: JsonObject,
    executor: Executor,
    *,
    handler_card: JsonObject | None = None,
    base: str = AGENT_URL,
) -> Handler:
    """Return the server over `card` and `executor`, as a handler of `HttpRequest`s.

    `handler_card` is the card its request handler checks versions against, when it differs
    from the served one (VER-CLIENT-002).
    """
    served = card_url(base)
    endpoints = {url for entry in _interfaces(card) if isinstance(url := entry.get("url"), str)}
    versions = {
        _minor(str(entry.get("protocolVersion")))
        for entry in _interfaces(handler_card or card)
        if entry.get("protocolBinding") == "JSONRPC"
    }
    tasks: dict[str, JsonObject] = {}
    uuid = Uuids()

    def failure(id: JsonValue, name: str, message: str) -> HttpResponse:
        error: JsonObject = {"code": ERRORS[name], "message": message}
        return respond(200, {"jsonrpc": "2.0", "id": id, "error": error})

    async def handle(request: HttpRequest, signal: AbortSignal) -> HttpResponse:
        del signal
        url = request.url.split("?", 1)[0]
        if request.method == "GET" and url == served:
            return respond(200, card)
        if request.method != "POST" or url not in endpoints:
            return respond(404, "Not Found", "text/plain")
        content_type = header(request.headers, "content-type")
        media = (content_type or "").split(";", 1)[0].strip().lower()
        if content_type is not None and media != "application/json":
            return failure(None, "ContentTypeNotSupportedError", "Unsupported Content-Type")
        try:
            body = as_object(json.loads(request.body))
        except ValueError:
            error: JsonObject = {"code": -32700, "message": "Invalid JSON payload."}
            return respond(200, {"jsonrpc": "2.0", "id": None, "error": error})
        id = body.get("id")
        requested = header(request.headers, "a2a-version") or "0.3"
        if _minor(requested) not in versions:
            error = {"code": -32009, "message": f"A2A version {requested} is not supported"}
            return respond(200, {"jsonrpc": "2.0", "id": id, "error": error})
        params = as_object(body.get("params"))
        message = as_object(params.get("message"))
        tenant = params.get("tenant")
        task_id = message.get("taskId")
        if isinstance(task_id, str):
            task = tasks.get(task_id)
            if task is None:
                return failure(id, "TaskNotFoundError", f"Task not found: {task_id}")
            context_id = str(task["contextId"])
        else:
            task = None
            task_id = uuid()
            context = message.get("contextId")
            context_id = context if isinstance(context, str) else uuid()
        bus = Bus()
        ctx = RequestContext(
            task_id=task_id,
            context_id=context_id,
            user_message=message,
            task=task,
            tenant=tenant if isinstance(tenant, str) else None,
        )
        try:
            await executor.execute(ctx, bus)
        except Exception:
            bus.task = bus.task or {"id": task_id, "contextId": context_id}
            bus.statuses.append({"state": "TASK_STATE_FAILED", "timestamp": TIMESTAMP})
        if bus.message is not None:
            return respond(200, {"jsonrpc": "2.0", "id": id, "result": {"message": bus.message}})
        stored = task or dict(bus.task or {"id": task_id, "contextId": context_id})
        history = stored.get("history")
        held = [*history] if isinstance(history, list) else []
        held.append(message)
        for status in bus.statuses:
            said = status.get("message")
            if said is not None:
                held.append(said)
            stored["status"] = status
        if bus.artifacts:
            stored["artifacts"] = [*bus.artifacts]
        stored["history"] = held
        tasks[task_id] = stored
        return respond(200, {"jsonrpc": "2.0", "id": id, "result": {"task": stored}})

    return handle
