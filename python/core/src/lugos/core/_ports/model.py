# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""The model port."""

from collections.abc import AsyncIterator
from typing import Protocol

from .._domain.model_call import ModelRequest, ModelStreamPart


class ModelPort(Protocol):
    """A chat model, implemented by an adapter. `stream` always streams."""

    @property
    def id(self) -> str:
        """`provider:model`: names the model in the caller's own policies."""
        ...

    def stream(self, request: ModelRequest) -> AsyncIterator[ModelStreamPart]:
        """Stream the reply to one model call."""
        ...
