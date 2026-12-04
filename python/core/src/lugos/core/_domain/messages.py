# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""The messages of a model request."""

from dataclasses import dataclass
from typing import TypeAlias


@dataclass(frozen=True, slots=True, kw_only=True)
class TextPart:
    """A part of a message holding text."""

    text: str


@dataclass(frozen=True, slots=True, kw_only=True)
class SystemMessage:
    """Trusted instructions. Untrusted content never goes here."""

    content: str


@dataclass(frozen=True, slots=True, kw_only=True)
class UserMessage:
    """What the user wrote: untrusted content."""

    content: tuple[TextPart, ...]


Message: TypeAlias = SystemMessage | UserMessage
"""A message of a model request."""
