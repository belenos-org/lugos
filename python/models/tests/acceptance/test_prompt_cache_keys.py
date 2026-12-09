# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/models/test/acceptance/prompt-cache-keys.test.ts
"""FR-RES24 to FR-RES26 (plan.md, M12; ADR 0015, sections 2 and 8).

cached_prompt_source keys each reference apart, version included, keeps one key's source call from
holding up another, and lets a failed revalidation be retried.
"""

import asyncio
from collections.abc import Callable

from lugos.core import AbortSignal
from lugos.models import cached_prompt_source
from lugos.testing import OfflineAsyncTestCase, Prompt, PromptRef, fixed_clock

from ..support.ports import settle


def prompt(ref: PromptRef, version: str) -> Prompt:
    """Return the prompt of `ref` at `version`."""
    return Prompt(
        name=ref.name, version=version, text=f"Sort the tickets (v{version}).", label=ref.label
    )


class ManualClock:
    """A clock the test moves by hand."""

    def __init__(self) -> None:
        """Start at 0."""
        self.at = 0

    def now(self) -> int:
        """Return the time the test set."""
        return self.at


class CountingSource:
    """A source that records each reference it is asked, and waits for that reference's gate."""

    def __init__(self, answer: Callable[[PromptRef], Prompt]) -> None:
        """Keep the answer; no reference is gated."""
        self.calls: list[PromptRef] = []
        self.gates: dict[PromptRef, asyncio.Event] = {}
        self.answer = answer

    async def get(self, ref: PromptRef, signal: AbortSignal | None = None) -> Prompt:
        """Record the call, wait for the reference's gate if it has one, then answer."""
        self.calls.append(ref)
        gate = self.gates.get(ref)
        if gate is not None:
            await gate.wait()
        return self.answer(ref)


class PromptCacheKeysTest(OfflineAsyncTestCase):
    """cachedPromptSource."""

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

    async def test_keys_do_not_wait_on_each_other(self) -> None:
        """given a miss of one reference whose source call waits on a gate, when another reference
        is fetched, then it resolves first with its own prompt and the source is called once for
        each
        """
        production = PromptRef(name="triage", label="production")
        staging = PromptRef(name="triage", label="staging")
        source = CountingSource(lambda ref: prompt(ref, "1" if ref == production else "2"))
        source.gates[production] = asyncio.Event()
        cached = cached_prompt_source(source, max_age_ms=60_000, clock=fixed_clock(0))
        settled: list[str] = []

        async def fetch(ref: PromptRef) -> Prompt:
            got = await cached.get(ref)
            settled.append(ref.label or "")
            return got

        first = asyncio.ensure_future(fetch(production))
        second = asyncio.ensure_future(fetch(staging))
        await settle()

        self.assertEqual(settled, ["staging"])
        self.assertEqual(
            await second,
            Prompt(name="triage", version="2", text="Sort the tickets (v2).", label="staging"),
        )
        source.gates[production].set()
        self.assertEqual((await first).version, "1")
        self.assertEqual(settled, ["staging", "production"])
        self.assertEqual(source.calls, [production, staging])

    async def test_retry_after_failed_revalidation(self) -> None:
        """given a cached label whose revalidation rejected, when the source recovers and the label
        is fetched stale again, then that revalidation replaces the stale entry and the next fetch
        gets the new version
        """
        outage = OSError("registry unreachable")
        down = False
        version = "1"

        def answer(ref: PromptRef) -> Prompt:
            if down:
                raise outage
            return prompt(ref, version)

        source = CountingSource(answer)
        errors: list[BaseException] = []
        time = ManualClock()
        cached = cached_prompt_source(source, max_age_ms=1_000, clock=time, on_error=errors.append)
        ref = PromptRef(name="triage", label="production")
        self.assertEqual((await cached.get(ref)).version, "1")

        down = True
        time.at = 5_000
        self.assertEqual((await cached.get(ref)).version, "1")
        await settle()
        self.assertEqual(errors, [outage])

        down, version = False, "2"
        self.assertEqual((await cached.get(ref)).version, "1")
        await settle()
        self.assertEqual((await cached.get(ref)).version, "2")
        self.assertEqual(len(source.calls), 3)
        self.assertEqual(errors, [outage])
