# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""Closing a port's stream, as `for await` and `yield*` call `return()` in the reference."""

from collections.abc import AsyncGenerator, AsyncIterator
from typing import TypeAlias

from lugos.core import ModelStreamPart

Parts: TypeAlias = AsyncIterator[ModelStreamPart]
"""A model stream."""


async def close(parts: Parts) -> None:
    """Close `parts` when it is an async generator; any other iterator has nothing to close."""
    if isinstance(parts, AsyncGenerator):
        await parts.aclose()
