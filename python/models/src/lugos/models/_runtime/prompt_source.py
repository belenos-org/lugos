# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""The prompt source port (ADR 0015, sections 2 and 8). Types only: lugos ships no prompt store.

The reference's types are structural, so these are protocols: `lugos.testing`'s `PromptRef` and
`Prompt` fit, as do the application's own classes. A source is generic over the reference and
prompt classes it takes and gives, since a dataclass is not interchangeable with another
(divergence D-28).
"""

from typing import Protocol, TypeVar

from lugos.core import AbortSignal


class PromptRef(Protocol):
    """A prompt by name, and by an immutable `version` or a movable `label`, never both.

    With neither, the source decides what the name resolves to.
    """

    @property
    def name(self) -> str:
        """The prompt's name."""
        ...

    @property
    def version(self) -> str | None:
        """An immutable version, or None."""
        ...

    @property
    def label(self) -> str | None:
        """A movable label, or None."""
        ...


class Prompt(Protocol):
    """A resolved prompt: always a concrete immutable `version`, with the `label` it came by."""

    @property
    def name(self) -> str:
        """The prompt's name."""
        ...

    @property
    def version(self) -> str:
        """The concrete version."""
        ...

    @property
    def text(self) -> str:
        """The application's own trusted text."""
        ...

    @property
    def label(self) -> str | None:
        """The label it was resolved through, or None."""
        ...


Ref = TypeVar("Ref", bound=PromptRef, contravariant=True)
Got = TypeVar("Got", bound=Prompt, covariant=True)


class PromptSource(Protocol[Ref, Got]):
    """The caller's store of prompts, which hold only the application's own trusted text."""

    async def get(self, ref: Ref, signal: AbortSignal | None = None) -> Got:
        """Resolve `ref`.

        A missing name, version or label raises a `LugosError` coded `prompt_not_found`; a
        reference with both `version` and `label` a `LugosConfigError`; an aborted `signal` its
        reason, unwrapped.
        """
        ...
