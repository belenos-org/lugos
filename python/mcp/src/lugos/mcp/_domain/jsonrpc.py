# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""MCP 2026-07-28 on the wire, the pure part (ADR 0024, section 4).

The JSON-RPC 2.0 envelopes, the protocol data each request carries in `_meta`, the HTTP headers,
and the reading of an answer.
"""

import base64
import math
from collections.abc import Mapping, Sequence

from lugos.core import JsonValue

from .tools import Declaration, is_object

VERSION = "2026-07-28"
"""The only protocol version spoken, without fallback (ADR 0010, section 1)."""

CLIENT_META: dict[str, JsonValue] = {
    "io.modelcontextprotocol/clientCapabilities": {"elicitation": {"form": {}}},
    "io.modelcontextprotocol/clientInfo": {"name": "lugos", "version": "0"},
    "io.modelcontextprotocol/protocolVersion": VERSION,
}
"""What every request carries in `params._meta`: lugos declares form elicitation only."""

UNSUPPORTED_VERSION = -32022


class RpcError(Exception):
    """An error answer of the server, or an answer lugos cannot read."""

    def __init__(self, message: str, code: int | None = None, data: JsonValue = None) -> None:
        """Keep the server's code and data beside its message."""
        super().__init__(message)
        self.code = code
        self.data = data


def request_body(
    id: JsonValue, method: str, params: Mapping[str, JsonValue]
) -> dict[str, JsonValue]:
    """Return a JSON-RPC request whose `_meta` holds `CLIENT_META` beside the given keys."""
    meta = params.get("_meta")
    extra = meta if is_object(meta) else {}
    return {
        "jsonrpc": "2.0",
        "id": id,
        "method": method,
        "params": {**params, "_meta": {**extra, **CLIENT_META}},
    }


def request_headers(method: str, name: str | None = None) -> dict[str, str]:
    """Return the headers of a request: media types, version, `Mcp-Method` and `Mcp-Name`."""
    headers = {
        "accept": "application/json, text/event-stream",
        "content-type": "application/json",
        "mcp-method": method,
        "mcp-protocol-version": VERSION,
    }
    return headers if name is None else {**headers, "mcp-name": name}


def _text_of(value: JsonValue) -> str | None:
    """Return an argument as a header's text, as the official SDK writes it, or None."""
    if isinstance(value, str):
        return value
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, int) and abs(value) <= 2**53 - 1:
        return str(value)
    if isinstance(value, float) and math.isfinite(value):
        return str(int(value)) if value.is_integer() and abs(value) < 2**53 else repr(value)
    return None


def _encoded(text: str) -> str:
    """Return a header value as is when plain ASCII without edge spaces, else as Base64."""
    plain = (
        text != ""
        and not (text.startswith("=?base64?") and text.endswith("?="))
        and text == text.strip()
        and all(char == "\t" or " " <= char <= "~" for char in text)
    )
    return text if plain else f"=?base64?{base64.b64encode(text.encode()).decode()}?="


def param_headers(declarations: Sequence[Declaration], arguments: JsonValue) -> dict[str, str]:
    """Return the `Mcp-Param-*` headers of a `tools/call`: each declared argument not null."""
    headers: dict[str, str] = {}
    for path, name in declarations:
        value = arguments
        for key in path:
            value = value.get(key) if isinstance(value, dict) else None
        text = _text_of(value)
        if text is not None:
            headers[f"mcp-param-{name.lower()}"] = _encoded(text)
    return headers


def result_of(message: object, method: str) -> dict[str, JsonValue]:
    """Return the result of a JSON-RPC answer, with its `resultType`; else raise `RpcError`."""
    if not is_object(message):
        raise RpcError(f"Invalid answer for {method}: not an object")
    error = message.get("error")
    if is_object(error):
        code, text = error.get("code"), error.get("message")
        number = code if isinstance(code, int) and not isinstance(code, bool) else None
        raise RpcError(str(text), number, error.get("data"))
    result = message.get("result")
    if not is_object(result):
        raise RpcError(f"Invalid result for {method}: not an object")
    kind = result.get("resultType")
    if kind is None:
        raise RpcError(
            f"Invalid result for {method}: missing required resultType — servers implementing "
            "protocol revision 2026-07-28 MUST include it (the absent-means-complete bridge "
            "applies only to earlier-revision servers)"
        )
    if not isinstance(kind, str):
        raise RpcError(f"Invalid result for {method}: non-string resultType")
    return result
