# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""An MCP 2026-07-28 server written by hand, answered in process through an `HttpTransport`.

It stands for the official server SDK the reference's tests build in process
(`packages/mcp/test/conformance/in-process-server.ts`): it answers `server/discover`, pages
`tools/list` and dispatches `tools/call` to the test's handler, as JSON or as an SSE stream, and
records each raw request. A behaviour the SDK server would not produce comes from `wire`, a
hand-written answer, as in the reference's tests. Nothing here opens a connection.
"""

import asyncio
import inspect
import json
from collections.abc import Awaitable, Callable, Mapping, Sequence
from dataclasses import dataclass, field

from lugos.core import AbortSignal, HttpRequest, HttpResponse, JsonSchema, JsonValue

from .exchanges import chunks

VERSION = "2026-07-28"


@dataclass(frozen=True, slots=True)
class Retry:
    """The request's JSON-RPC id and what a retried `tools/call` carries."""

    id: JsonValue
    input_responses: JsonValue
    request_state: JsonValue


@dataclass(frozen=True, slots=True)
class Recorded:
    """One raw request the client sent, as the server received it."""

    request: HttpRequest
    body: dict[str, JsonValue]

    @property
    def method(self) -> str | None:
        """The JSON-RPC method."""
        method = self.body.get("method")
        return method if isinstance(method, str) else None

    @property
    def params(self) -> dict[str, JsonValue]:
        """The request's params."""
        params = self.body.get("params")
        return params if isinstance(params, dict) else {}

    def header(self, name: str) -> str | None:
        """Return a header, by name without case."""
        return next((v for k, v in self.request.headers.items() if k.lower() == name), None)


Result = Mapping[str, JsonValue]
Handler = Callable[[str, dict[str, JsonValue], Retry], "Result | Awaitable[Result]"]
Wire = Callable[[Recorded, int], "HttpResponse | None"]


def text_result(text: str) -> dict[str, JsonValue]:
    """Return a text-only `tools/call` result."""
    return {"content": [{"type": "text", "text": text}]}


def answering(text: str) -> Handler:
    """Return a `tools/call` handler answering every tool with `text`."""

    def call(_name: str, _args: dict[str, JsonValue], _retry: Retry) -> dict[str, JsonValue]:
        return text_result(text)

    return call


def json_response(value: JsonValue, status: int = 200) -> HttpResponse:
    """Return a JSON answer."""
    body = json.dumps(value).encode()
    return HttpResponse(
        status=status, headers={"content-type": "application/json"}, body=chunks(body)
    )


def sse_response(*messages: JsonValue, split: int = 7) -> HttpResponse:
    """Return an SSE answer holding `messages`, cut into chunks of `split` bytes."""
    text = "".join(f"event: message\ndata: {json.dumps(m)}\n\n" for m in messages).encode()
    parts = [text[i : i + split] for i in range(0, len(text), split)]
    return HttpResponse(
        status=200, headers={"content-type": "text/event-stream"}, body=chunks(*parts)
    )


@dataclass
class McpServer:
    """A server listing `tools` and answering `tools/call` with `call`."""

    name: str
    tools: Sequence[JsonValue]
    call: Handler = lambda name, args, retry: text_result("ok")
    page_size: int | None = None
    wire: Wire | None = None
    sse: bool = False
    requests: list[Recorded] = field(default_factory=list[Recorded])

    def calls(self, method: str) -> list[Recorded]:
        """Return the recorded requests whose JSON-RPC method is `method`."""
        return [recorded for recorded in self.requests if recorded.method == method]

    async def send(self, request: HttpRequest, signal: AbortSignal) -> HttpResponse:
        """Record the request and answer it, as the SDK server's handler does."""
        body: JsonValue = json.loads(request.body) if request.body else {}
        recorded = Recorded(request, body if isinstance(body, dict) else {})
        self.requests.append(recorded)
        if self.wire is not None:
            answer = self.wire(recorded, len(self.requests) - 1)
            if answer is not None:
                return answer
        handled = asyncio.ensure_future(self._answer(recorded))
        aborted = asyncio.ensure_future(signal.wait())
        await asyncio.wait((handled, aborted), return_when=asyncio.FIRST_COMPLETED)
        if not handled.done():
            handled.cancel()
            reason = signal.reason
            assert reason is not None
            raise reason
        aborted.cancel()
        message = handled.result()
        return sse_response(message) if self.sse else json_response(message)

    async def _answer(self, recorded: Recorded) -> JsonValue:
        id, params = recorded.body.get("id"), recorded.params
        meta: JsonValue = {
            "io.modelcontextprotocol/serverInfo": {"name": self.name, "version": "1.0.0"}
        }
        if recorded.method == "server/discover":
            result: dict[str, JsonValue] = {
                "supportedVersions": [VERSION],
                "capabilities": {"tools": {"listChanged": True}},
            }
        elif recorded.method == "tools/list":
            cursor = params.get("cursor")
            start = int(cursor) if isinstance(cursor, str) else 0
            end = start + (self.page_size or len(self.tools))
            result = {"tools": list(self.tools[start:end])}
            if end < len(self.tools):
                result["nextCursor"] = str(end)
        elif recorded.method == "tools/call":
            arguments = params.get("arguments")
            retry = Retry(id, params.get("inputResponses"), params.get("requestState"))
            try:
                answered = self.call(
                    str(params.get("name")), arguments if isinstance(arguments, dict) else {}, retry
                )
                result = dict(await answered if inspect.isawaitable(answered) else answered)
            except Exception as failure:
                internal: JsonValue = {"code": -32603, "message": str(failure)}
                return {"jsonrpc": "2.0", "id": id, "error": internal}
        else:
            missing: JsonValue = {"code": -32601, "message": f"Method not found: {recorded.method}"}
            return {"jsonrpc": "2.0", "id": id, "error": missing}
        return {
            "jsonrpc": "2.0",
            "id": id,
            "result": {"resultType": "complete", **result, "_meta": meta},
        }


def tool(name: str, description: str | None = None, **extra: JsonValue) -> dict[str, JsonValue]:
    """Return a listed tool, with an empty object schema unless `inputSchema` is given."""
    listed: dict[str, JsonValue] = {
        "name": name,
        "inputSchema": {"type": "object", "properties": {}},
    }
    if description is not None:
        listed["description"] = description
    return {**listed, **extra}


def input_required(
    input_requests: Mapping[str, JsonValue] | None = None, request_state: str | None = None
) -> dict[str, JsonValue]:
    """Return an `input_required` result; `requestState` only when given."""
    result: dict[str, JsonValue] = {"resultType": "input_required"}
    if input_requests is not None:
        result["inputRequests"] = dict(input_requests)
    if request_state is not None:
        result["requestState"] = request_state
    return result


def form(message: str, schema: JsonValue, mode: bool = False) -> dict[str, JsonValue]:
    """Return a form-mode `elicitation/create` input request."""
    params: dict[str, JsonValue] = {"message": message, "requestedSchema": schema}
    return {
        "method": "elicitation/create",
        "params": {"mode": "form", **params} if mode else params,
    }


YES_NO: JsonSchema = {
    "type": "object",
    "properties": {"ok": {"type": "boolean"}},
    "required": ["ok"],
}
"""A one-question form: MCP's boolean primitive."""
