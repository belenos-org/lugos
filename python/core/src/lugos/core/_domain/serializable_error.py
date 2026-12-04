# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""Errors as plain, JSON-safe data."""

from dataclasses import dataclass

from .json import JsonObject, JsonValue, read, write


@dataclass(frozen=True, slots=True, kw_only=True)
class SerializableError:
    """An error as `run.error` carries it: its class name, its message and its code, if any."""

    name: str
    message: str
    code: str | None = None


def to_serializable_error(error: object) -> SerializableError:
    """Turn anything an adapter raised into a `SerializableError`."""
    if not isinstance(error, BaseException):
        return SerializableError(name="Error", message=str(error))
    code = getattr(error, "code", None)
    return SerializableError(
        name=type(error).__name__, message=str(error), code=code if isinstance(code, str) else None
    )


def serializable_error_to_json(error: SerializableError) -> JsonObject:
    """Return the reference's JSON form of a serializable error."""
    return write(SerializableError, error)


def serializable_error_from_json(value: JsonValue, where: str = "error") -> SerializableError:
    """Read a serializable error."""
    return read(SerializableError, value, where)
