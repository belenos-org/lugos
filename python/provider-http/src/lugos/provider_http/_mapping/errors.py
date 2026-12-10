# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""Provider failures as values: HTTP statuses and error envelopes become a `ProviderError`."""

import json
import re
from typing import Literal, TypeAlias

from lugos.core import JsonValue, LugosError

ProviderErrorCode: TypeAlias = Literal[
    "provider_error",
    "credentials_unavailable",
    "mapping_unsupported",
    "context_overflow",
    "rate_limited",
    "quota_exceeded",
    "overloaded",
]
"""`credentials_unavailable`, `mapping_unsupported`, the four codes a wire format signals, or
`provider_error`."""

_TOO_LONG = re.compile(r"^prompt is too long", re.IGNORECASE)


def is_retryable_status(status: int) -> bool:
    """Whether a failure with this status is worth retrying; status 0 means no HTTP response."""
    return status in (0, 408, 409, 429) or status >= 500


class ProviderError(LugosError):
    """A failed exchange with the provider.

    `code` is `context_overflow`, `rate_limited`, `quota_exceeded` or `overloaded` when the wire
    format signals it, `credentials_unavailable` when the caller's credentials could not be
    resolved and `mapping_unsupported` when the wire format cannot carry a part of the request (no
    request was sent in either case), else `provider_error`. `status` is the HTTP status, or 0 when
    no response arrived; `provider_code` is the provider's own error code or type, when it sent
    one. `retryable` tells whether a later attempt may succeed: true for `rate_limited` and
    `overloaded`, false for the other signalled codes, for credentials and for a mapping, else by
    status; the `retryable` argument overrides it.
    """

    code: ProviderErrorCode

    def __init__(
        self,
        *,
        status: int,
        message: str,
        code: ProviderErrorCode = "provider_error",
        provider_code: str | None = None,
        retryable: bool | None = None,
    ) -> None:
        """Keep the fields, and derive `retryable` unless it is given."""
        super().__init__(code, message)
        self.status: int = status
        self.provider_code: str | None = provider_code
        self.retryable: bool = (
            retryable
            if retryable is not None
            else code in ("rate_limited", "overloaded")
            or (code == "provider_error" and is_retryable_status(status))
        )


def _text(value: JsonValue) -> str | None:
    return value if isinstance(value, str) and value != "" else None


def code_of(status: int, envelope: dict[str, JsonValue]) -> ProviderErrorCode:
    """Return the code an error object signals.

    In this order: a quota or spend limit, a context overflow, a rate limit (or status 429), an
    overload (or status 529). Its `code`, `type` and `details.error_code` are read apart.
    """
    names = [_text(envelope.get("code")), _text(envelope.get("type"))]
    details = envelope.get("details")
    if (
        "insufficient_quota" in names
        or any(name is not None and name.endswith("_spend_limit_exceeded") for name in names)
        or (
            isinstance(details, dict)
            and details.get("error_code") == "enforced_spend_limit_reached"
        )
    ):
        return "quota_exceeded"
    message = _text(envelope.get("message")) or ""
    if "context_length_exceeded" in names or (status == 400 and _TOO_LONG.match(message)):
        return "context_overflow"
    if status == 429 or {"rate_limit_error", "rate_limit_exceeded", "too_many_requests"} & set(
        names
    ):
        return "rate_limited"
    if status == 529 or {"overloaded_error", "server_is_overloaded"} & set(names):
        return "overloaded"
    return "provider_error"


def _envelope_of(value: JsonValue) -> dict[str, JsonValue] | None:
    """Return the error object of `{"error": {...}}` or of the legacy `{"object": "error"}`."""
    if not isinstance(value, dict):
        return None
    error = value.get("error")
    if isinstance(error, dict):
        return error
    return value if value.get("object") == "error" else None


def _from_envelope(
    status: int, envelope: dict[str, JsonValue], retryable: bool | None = None
) -> ProviderError:
    return ProviderError(
        code=code_of(status, envelope),
        status=status,
        message=_text(envelope.get("message")) or f"HTTP {status}",
        provider_code=_text(envelope.get("code")) or _text(envelope.get("type")),
        retryable=retryable,
    )


def error_from_envelope(status: int, value: JsonValue) -> ProviderError | None:
    """Return the ProviderError of an error envelope, coded by `code_of`; None for another value.

    The provider code is the envelope's string `code`, else its `type`.
    """
    envelope = _envelope_of(value)
    return None if envelope is None else _from_envelope(status, envelope)


def error_from_response(status: int, body: str, retryable: bool | None = None) -> ProviderError:
    """Return the ProviderError of a non-2xx response with this body text.

    A body with no error envelope is coded by its status alone. `retryable` overrides the derived
    value (`x-should-retry: false`).
    """
    try:
        value: JsonValue = json.loads(body)
    except ValueError:
        value = None
    return _from_envelope(status, _envelope_of(value) or {}, retryable)
