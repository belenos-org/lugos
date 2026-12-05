# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""An in-memory prompt source for offline tests and examples (ADR 0015, sections 2 and 8).

Its types are declared here structurally, as the reference's `lugos.testing` declares them beside
its models package's prompt port.
"""

from collections.abc import Sequence
from dataclasses import dataclass
from typing import Protocol

from lugos.core import AbortSignal, LugosConfigError, LugosError


@dataclass(frozen=True, slots=True, kw_only=True)
class PromptEntry:
    """One prompt of a fixture: a version of a name, and the labels that point to it."""

    name: str
    version: str
    text: str
    labels: Sequence[str] = ()


@dataclass(frozen=True, slots=True, kw_only=True)
class PromptRef:
    """A reference to a prompt: a bare name, or a name with a `version` or with a `label`."""

    name: str
    version: str | None = None
    label: str | None = None


@dataclass(frozen=True, slots=True, kw_only=True)
class Prompt:
    """A fetched prompt: always a concrete version, and the label it was fetched by, if any."""

    name: str
    version: str
    text: str
    label: str | None = None


class PromptSourceShape(Protocol):
    """A prompt source: resolves a reference to a concrete version of a prompt."""

    async def get(self, ref: PromptRef, signal: AbortSignal | None = None) -> Prompt:
        """Return the prompt `ref` names; raise `LugosError` coded `prompt_not_found` if none."""
        ...


class MemoryPromptSource:
    """A prompt source held in memory; use `memory_prompt_source`."""

    def __init__(self, prompts: Sequence[PromptEntry]) -> None:
        """Hold `prompts`, in order."""
        self._prompts = tuple(prompts)

    async def get(self, ref: PromptRef, signal: AbortSignal | None = None) -> Prompt:
        """Return the last entry listed that `ref` names."""
        if signal is not None:
            signal.throw_if_aborted()
        if ref.version is not None and ref.label is not None:
            raise LugosConfigError("memory_prompt_source: version and label are exclusive")
        for entry in reversed(self._prompts):
            if (
                entry.name == ref.name
                and (ref.version is None or entry.version == ref.version)
                and (ref.label is None or ref.label in entry.labels)
            ):
                return Prompt(
                    name=entry.name, version=entry.version, text=entry.text, label=ref.label
                )
        raise LugosError("prompt_not_found", f"memory_prompt_source: no {ref!r}")


def memory_prompt_source(prompts: Sequence[PromptEntry]) -> MemoryPromptSource:
    """Return a prompt source held in memory, over `PromptEntry` values.

    A bare name resolves to the last entry listed for it, a label to the last entry listing it. A
    missing name, version or label raises a `LugosError` coded `prompt_not_found`; a version and a
    label together raise `LugosConfigError`; an aborted `signal` raises its reason, unwrapped.
    """
    return MemoryPromptSource(prompts)
