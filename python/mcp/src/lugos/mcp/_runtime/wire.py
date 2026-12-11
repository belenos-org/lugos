# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""MCP 2026-07-28 on the wire: one JSON-RPC request per HTTP POST, through the caller's transport.

The answer comes as a JSON body or as an SSE stream, read here until the answer to the request
arrives (a private reader: the core's SSE parser belongs to `lugos.provider_http`). No redirect is
followed (D-51): a 3xx answer is a failure, as any other answer lugos cannot read.
"""

import codecs
import json
from collections.abc import AsyncGenerator, AsyncIterator, Callable, Mapping

from lugos.core import AbortSignal, HttpRequest, HttpResponse, HttpTransport, JsonValue, json_text

from .._domain.jsonrpc import RpcError, request_body, request_headers, result_of
from .._domain.tools import is_object
from .ids import tagged, untagged


async def _close(body: AsyncIterator[bytes]) -> None:
    if isinstance(body, AsyncGenerator):
        await body.aclose()


async def _sse_answer(body: AsyncIterator[bytes], id: JsonValue) -> JsonValue:
    """Return the first message of an SSE stream that answers `id`, then close the stream."""
    decoder = codecs.getincrementaldecoder("utf-8")(errors="replace")
    buffer, data = "", list[str]()
    # A CR that ended the last chunk: an LF beginning the next one ends the same line.
    after_cr = False
    try:
        async for chunk in body:
            text = decoder.decode(chunk)
            if not text:
                continue
            if after_cr:
                text = text.removeprefix("\n")
            after_cr = text.endswith("\r")
            buffer += text
            *lines, buffer = buffer.replace("\r\n", "\n").replace("\r", "\n").split("\n")
            for line in lines:
                if line.startswith("data:"):
                    data.append(line[5:].removeprefix(" "))
                elif line == "" and data:
                    text, data = "\n".join(data), []
                    message: object = json.loads(text)
                    if is_object(message) and message.get("id") == id:
                        return message
    finally:
        await _close(body)
    raise RpcError("the MCP server closed its event stream without answering")


async def _text(body: AsyncIterator[bytes]) -> str:
    return b"".join([chunk async for chunk in body]).decode("utf-8", errors="replace")


class Wire:
    """One connection's requests: its id tag and counters, the URL and the caller's headers."""

    def __init__(
        self,
        url: str,
        transport: HttpTransport,
        headers: Callable[[], Mapping[str, str]] | None,
        tag: str,
    ) -> None:
        """Send to `url` through `transport`, tagging each request id with `tag`."""
        self._url, self._transport, self._headers, self._tag = url, transport, headers, tag
        self.closed = False
        self._probes = 0
        self._next = 0

    async def close(self) -> None:
        """End the connection: a request after it is never sent."""
        self.closed = True

    def probe_id(self) -> str:
        """Return the id of the next `server/discover` probe."""
        self._probes += 1
        return f"server-discover-probe-{self._probes}"

    def request_id(self) -> int:
        """Return the id of the next request."""
        self._next += 1
        return self._next - 1

    async def request(
        self,
        method: str,
        params: Mapping[str, JsonValue],
        signal: AbortSignal,
        *,
        id: str | int,
        headers: Mapping[str, str] | None = None,
    ) -> dict[str, JsonValue]:
        """Send one request and return its result; raises `RpcError` for any other answer."""
        message = tagged(request_body(id, method, params), self._tag)
        name = params.get("name") if method == "tools/call" else None
        sent = {
            **request_headers(method, name if isinstance(name, str) else None),
            **(headers or {}),
        }
        extra: Mapping[str, str] = self._headers() if self._headers else {}
        for key, value in extra.items():
            sent[key.lower()] = value
        request = HttpRequest(
            url=self._url, method="POST", headers=sent, body=json_text(dict(message)).encode()
        )
        try:
            response = await self._transport.send(request, signal)
        except Exception as error:
            if method != "server/discover":
                raise
            # The SDK reports a transport failure of the discovery probe with its own prefix.
            raise RpcError(f"Version negotiation probe failed: {error}") from error
        return result_of(untagged(await self._answer(response, message["id"]), self._tag), method)

    async def _answer(self, response: HttpResponse, id: JsonValue) -> Mapping[str, JsonValue]:
        status = response.status
        kind = next((v for k, v in response.headers.items() if k.lower() == "content-type"), "")
        if 300 <= status < 400:
            await _close(response.body)
            raise RpcError(
                f"the MCP server answered HTTP {status}, a redirect lugos does not follow"
            )
        if status < 300 and kind.split(";")[0].strip().lower() == "text/event-stream":
            answer = await _sse_answer(response.body, id)
        else:
            text = await _text(response.body)
            try:
                answer: object = json.loads(text)
            except ValueError:
                raise RpcError(f"the MCP server answered HTTP {status}: {text[:200]}") from None
        if not is_object(answer) or (status >= 300 and "error" not in answer):
            raise RpcError(f"the MCP server answered HTTP {status} without a JSON-RPC answer")
        if answer.get("id") != id:
            # The SDK sets aside an answer to no request it sent; the request then fails (D-52).
            shown = json_text(dict(answer))
            raise RpcError(f"Received a response for an unknown message ID: {shown}")
        return answer
