# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""cached_prompt_source keeps one entry and one source call per reference.

Written during the M18 wave-3 adversarial window (ADR 0020, section 1): the reference tests of the
same name are not yet in the pin.
"""

from collections.abc import Callable

from lugos.core import AbortSignal
from lugos.models import cached_prompt_source
from lugos.testing import OfflineAsyncTestCase, Prompt, PromptRef, fixed_clock


def prompt(ref: PromptRef, version: str) -> Prompt:
    """Return the prompt of `ref` at `version`."""
    return Prompt(
        name=ref.name, version=version, text=f"Sort the tickets (v{version}).", label=ref.label
    )


class CountingSource:
    """A source that records each reference it is asked."""

    def __init__(self, answer: Callable[[PromptRef], Prompt]) -> None:
        """Keep the answer."""
        self.calls: list[PromptRef] = []
        self.answer = answer

    async def get(self, ref: PromptRef, signal: AbortSignal | None = None) -> Prompt:
        """Record the call, then answer."""
        self.calls.append(ref)
        return self.answer(ref)


class PromptCacheKeysTest(OfflineAsyncTestCase):
    """cached_prompt_source, one reference at a time"""

    async def test_version_in_key(self) -> None:
        """given one cachedPromptSource, when triage is fetched at version 1, at version 2 and by
        its bare name, then the source is called three times and each fetch gets its own text
        """
        source = CountingSource(lambda ref: prompt(ref, ref.version or "3"))
        cached = cached_prompt_source(source, max_age_ms=60_000, clock=fixed_clock(0))

        texts = [
            (await cached.get(PromptRef(name="triage", version="1"))).text,
            (await cached.get(PromptRef(name="triage", version="2"))).text,
            (await cached.get(PromptRef(name="triage"))).text,
        ]

        self.assertEqual(
            source.calls,
            [
                PromptRef(name="triage", version="1"),
                PromptRef(name="triage", version="2"),
                PromptRef(name="triage"),
            ],
        )
        self.assertEqual(
            texts, ["Sort the tickets (v1).", "Sort the tickets (v2).", "Sort the tickets (v3)."]
        )
