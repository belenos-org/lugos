# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""The JSON-RPC 2.0 envelope of a blocking `SendMessage`, written on the wire (ADR 0024, §4).

The reference sends it through the official SDK's client (`@a2a-js/sdk` 1.3.0); this module
writes the same request and reads the reply as that client does, with its error names and texts,
so that the model reads the same failures. Two texts differ: an HTTP error omits the status text,
which `HttpResponse` does not carry, and a redirect is refused with lugos's own text (D-50).
"""

import json
from typing import Literal

from lugos.core import JsonValue, json_text

from .card import JsonRecord, is_record

A2A_VERSION = "1.0"
"""The protocol version every request carries in `A2A-Version`."""
SEND_MESSAGE = "SendMessage"

_ERRORS = {
    -32001: "TaskNotFoundError",
    -32002: "TaskNotCancelableError",
    -32003: "PushNotificationNotSupportedError",
    -32004: "UnsupportedOperationError",
    -32005: "ContentTypeNotSupportedError",
    -32006: "InvalidAgentResponseError",
    -32007: "ExtendedAgentCardNotConfiguredError",
    -32008: "ExtensionSupportRequiredError",
    -32009: "VersionNotSupportedError",
    -32602: "RequestMalformedError",
    -32700: "RequestMalformedError",
    -32600: "RequestMalformedError",
    -32601: "RequestMalformedError",
}
"""The SDK's error class for each JSON-RPC code; any other is `JsonRpcTransportError`."""


class WireError(Exception):
    """A failure on the wire; its text is `<name>: <message>`, as the SDK's errors read."""


def message_of(error: Exception) -> str:
    """Return `error` as the model reads it: `<name>: <message>`."""
    return str(error) if isinstance(error, WireError) else f"{type(error).__name__}: {error}"


def redirect(method: str, url: str, status: int) -> WireError:
    """Return the refusal of a redirect, which lugos never follows (D-50)."""
    return WireError(
        f"Error: {method} {url} was answered with a redirect ({status}),"
        " which lugos does not follow"
    )


def send_message(id: int, message: JsonRecord, tenant: str | None) -> bytes:
    """Return the body of a blocking `SendMessage` request."""
    params: JsonRecord = {"message": message, "configuration": {}}
    if tenant is not None:
        params["tenant"] = tenant
    envelope = {"jsonrpc": "2.0", "method": SEND_MESSAGE, "params": params, "id": id}
    return json.dumps(envelope, ensure_ascii=False).encode()


def _shown(value: JsonValue) -> str:
    """Return `value` as ECMAScript's `String()` writes it, as the SDK's texts show it.

    A string as it is, an array's items joined by commas (a `null` item empty), an object
    `[object Object]`, a number as ECMAScript writes it.
    """
    if isinstance(value, str):
        return value
    if isinstance(value, list):
        return ",".join("" if item is None else _shown(item) for item in value)
    if isinstance(value, dict):
        return "[object Object]"
    return json_text(value)


def _truthy(value: JsonValue) -> bool:
    """Return whether ECMAScript reads `value` as true: an empty array or object is true."""
    return value not in (None, False, 0, "")


def _rpc_error(error: JsonValue) -> WireError:
    record = error if is_record(error) else {}
    code = record.get("code")
    name = None
    if isinstance(code, int | float) and not isinstance(code, bool) and float(code).is_integer():
        name = _ERRORS.get(int(code))
    # The SDK's error class falls back to its own text when the message is absent or `null`.
    message = record.get("message")
    shown = "An unexpected error occurred." if message is None else _shown(message)
    return WireError(f"{name or 'JsonRpcTransportError'}: {shown}")


def read_reply(status: int, text: str, id: int) -> tuple[Literal["task", "message"], JsonValue]:
    """Return the task or the message a `SendMessage` reply holds; raise `WireError` otherwise."""
    if not 200 <= status < 300:
        try:
            body = json.loads(text)
        except ValueError:
            body = None
        # The SDK's `errorJson.jsonrpc && errorJson.error`: any truthy error, an object or not.
        if is_record(body) and _truthy(body.get("jsonrpc")) and _truthy(body.get("error")):
            raise _rpc_error(body["error"])
        raise WireError(f"Error: HTTP error for {SEND_MESSAGE}! Status: {status}. Response: {text}")
    body = json.loads(text)
    if not is_record(body) or body.get("jsonrpc") != "2.0":
        got = (
            json.dumps(body.get("jsonrpc"))
            if is_record(body) and "jsonrpc" in body
            else "undefined"
        )
        raise WireError(
            f"Error: Invalid JSON-RPC response for {SEND_MESSAGE}:"
            f" expected 'jsonrpc' to be exactly '2.0', got {got}."
        )
    if "error" in body:
        raise _rpc_error(body["error"])
    got = body.get("id")
    # The SDK's `!==`: a JSON number equal to the id, and nothing else (true is not 1).
    if isinstance(got, bool) or not isinstance(got, (int, float)) or got != id:
        shown = _shown(got) if "id" in body else "undefined"
        raise WireError(
            f"Error: JSON-RPC response ID mismatch for method {SEND_MESSAGE}."
            f" Expected {id}, got {shown}."
        )
    result = body.get("result")
    result = result if is_record(result) else {}
    if is_record(result.get("task")):
        return "task", result["task"]
    if is_record(result.get("message")):
        return "message", result["message"]
    raise WireError("Error: Invalid response: missing payload")
