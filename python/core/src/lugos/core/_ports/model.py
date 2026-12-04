# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""The model port."""

from collections.abc import AsyncIterator
from typing import Protocol

from .._domain.model_call import ModelRequest, ModelStreamPart
from .abort import AbortSignal


class ModelPort(Protocol):
    """A chat model, implemented by an adapter. `stream` always streams.

    Once `signal` fires, iteration raises `signal.reason`, unwrapped, and no further part follows.
    The signal is an argument rather than a field of the request, so that a request stays data.
    """

    @property
    def id(self) -> str:
        """`provider:model`: names the model in the caller's own policies."""
        ...

    def stream(self, request: ModelRequest, signal: AbortSignal) -> AsyncIterator[ModelStreamPart]:
        """Stream the reply to one model call."""
        ...
