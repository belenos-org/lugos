# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/models/test/usage/read-a-prompt-through-a-cache.test.ts
"""Task: read your agent's instructions from your prompt registry by name and label.

`cached_prompt_source` keeps serving them while the registry is slow or down. `PromptRef` and
`Prompt` are protocols: your own reference and prompt classes fit, and the cached source gives
back the classes your registry uses.
"""

import asyncio
from dataclasses import dataclass, replace

from lugos.core import (
    AbortSignal,
    Budget,
    Clock,
    FinishPart,
    FinishReason,
    LugosError,
    TextDeltaPart,
    define_agent,
)
from lugos.models import Prompt, PromptRef, PromptSource, cached_prompt_source
from lugos.testing import OfflineAsyncTestCase, fake_model


@dataclass(frozen=True, slots=True, kw_only=True)
class Ref:
    """Your reference to a prompt: a name, and a version or a label."""

    name: str
    version: str | None = None
    label: str | None = None


@dataclass(frozen=True, slots=True, kw_only=True)
class StoredPrompt:
    """A prompt as your registry stores it."""

    name: str
    version: str
    text: str
    label: str | None = None


class Registry:
    """Your registry client: here a dict, in production an HTTP client or a database."""

    def __init__(self, prompts: dict[str, StoredPrompt]) -> None:
        """Hold `prompts` by `name#label`."""
        self.prompts = prompts
        self.down = False
        self.calls = 0

    async def get(self, ref: Ref, signal: AbortSignal | None = None) -> StoredPrompt:
        """Read a prompt, or fail when the registry is down."""
        if signal is not None:
            signal.throw_if_aborted()
        self.calls += 1
        if self.down:
            raise ConnectionError("registry unreachable")
        key = f"{ref.name}#{ref.label or ref.version or 'latest'}"
        prompt = self.prompts.get(key)
        if prompt is None:
            raise LugosError("prompt_not_found", f"no prompt {key}")
        return prompt if ref.label is None else replace(prompt, label=ref.label)


class Now:
    """A clock you move by hand; leave it to the system clock in production."""

    def __init__(self) -> None:
        """Start at 0."""
        self.at = 0

    def now(self) -> int:
        """Return the time."""
        return self.at


def instructions(prompt: Prompt) -> str:
    """Any prompt class with a name, a version and a text fits `Prompt`."""
    return prompt.text


class ReadAPromptThroughACacheTest(OfflineAsyncTestCase):
    """read a prompt through a cache"""

    async def test_stale_keeps_serving(self) -> None:
        """given cachedPromptSource over your registry, when the agent is built twice from a label
        and the registry then goes down, then the registry is read once, the version is known,
        and the stale prompt keeps serving
        """
        triage = StoredPrompt(name="triage", version="7", text="Sort the ticket by urgency.")
        registry = Registry({"triage#production": triage})
        source: PromptSource[Ref, StoredPrompt] = registry
        now = Now()
        clock: Clock = now
        failures: list[BaseException] = []
        prompts = cached_prompt_source(
            source,
            max_age_ms=60_000,  # a label may move: read it again at most once a minute
            clock=clock,
            on_error=failures.append,
        )

        prompt = await prompts.get(Ref(name="triage", label="production"))
        agent = define_agent(
            name="triage",
            instructions=instructions(prompt),
            model=fake_model(
                [
                    [
                        TextDeltaPart(delta="urgent"),
                        FinishPart(finish_reason=FinishReason(unified="stop")),
                    ]
                ]
            ),
            budget=Budget(max_steps=1),
        )
        self.assertEqual((await agent.run("The site is down.").result).output, "urgent")
        self.assertEqual(prompt, replace(triage, label="production"))

        await prompts.get(Ref(name="triage", label="production"))
        self.assertEqual(registry.calls, 1)

        registry.down = True
        now.at = 120_000
        stale = await prompts.get(Ref(name="triage", label="production"))
        for _ in range(3):
            await asyncio.sleep(0)  # the revalidation runs in the background
        self.assertEqual(stale.version, "7")
        self.assertEqual([str(failure) for failure in failures], ["registry unreachable"])

    async def test_bundled_fallback(self) -> None:
        """given a bundled fallback, when the registry is down on the first read, then the bundled
        prompt answers with its own version, and a missing prompt still rejects with
        prompt_not_found
        """
        registry = Registry({})
        bundled = StoredPrompt(name="triage", version="bundled-1", text="Sort the ticket.")

        def fallback(ref: PromptRef) -> StoredPrompt:
            return replace(bundled, name=ref.name)

        prompts = cached_prompt_source(registry, max_age_ms=60_000, clock=Now(), fallback=fallback)

        with self.assertRaises(LugosError) as missing:
            await prompts.get(Ref(name="triage", version="7"))
        self.assertEqual(missing.exception.code, "prompt_not_found")
        registry.down = True
        self.assertEqual(await prompts.get(Ref(name="triage", version="7")), bundled)
        # A reference names a version or a label, never both.
        with self.assertRaises(LugosError) as both:
            await prompts.get(Ref(name="triage", version="7", label="production"))
        self.assertEqual(both.exception.code, "config_invalid")
