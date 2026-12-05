# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""Runner-agnostic contract suite for prompt sources (ADR 0015, section 8).

A case raises `AssertionError` naming the broken rule; the cases import no test runner.
"""

import inspect
from collections.abc import Awaitable, Callable, Coroutine, Sequence

from lugos.core import AbortController, LugosError

from ._contracts import ContractCase
from ._prompts import Prompt, PromptEntry, PromptRef, PromptSourceShape

_SPACED = "  Sort {ticket} by urgency — été ✓\n"
_FIXTURE = (
    PromptEntry(name="triage", version="1", text=_SPACED, labels=("staging",)),
    PromptEntry(name="triage", version="2", text="Sort {ticket} by age.", labels=("production",)),
    PromptEntry(name="reply", version="1", text="Answer {customer} politely."),
)

_Check = Callable[[PromptSourceShape], Coroutine[None, None, None]]


def _same(what: str, actual: object, expected: object) -> None:
    if actual != expected:
        raise AssertionError(f"{what}: expected {expected!r}, got {actual!r}")


async def _rejects(what: str, fetched: Awaitable[Prompt], expected: str | BaseException) -> None:
    """Fail unless `fetched` raises `expected`, or a `LugosError` coded `expected`."""
    try:
        prompt = await fetched
    except Exception as error:
        coded = isinstance(error, LugosError) and error.code == expected
        if not coded and error is not expected:
            raise AssertionError(f"{what}: raised {error!r}") from error
        return
    raise AssertionError(f"{what}: returned {prompt!r}")


async def _version(source: PromptSourceShape) -> None:
    prompt = await source.get(PromptRef(name="triage", version="1"))
    _same("triage@1", prompt, Prompt(name="triage", version="1", text=_SPACED))


async def _label(source: PromptSourceShape) -> None:
    prompt = await source.get(PromptRef(name="triage", label="staging"))
    _same(
        "triage#staging", prompt, Prompt(name="triage", version="1", text=_SPACED, label="staging")
    )


async def _bare(source: PromptSourceShape) -> None:
    bare = await source.get(PromptRef(name="reply"))
    pinned = await source.get(PromptRef(name="reply", version=bare.version))
    _same("reply then its version", [bare.version, pinned.text], ["1", bare.text])


async def _missing(source: PromptSourceShape) -> None:
    code = "prompt_not_found"
    await _rejects("unknown name", source.get(PromptRef(name="missing")), code)
    await _rejects("unknown version", source.get(PromptRef(name="triage", version="9")), code)
    await _rejects("unknown label", source.get(PromptRef(name="triage", label="beta")), code)


async def _reference(source: PromptSourceShape) -> None:
    both = PromptRef(name="triage", version="1", label="staging")
    await _rejects("version and label", source.get(both), "config_invalid")


async def _repeat(source: PromptSourceShape) -> None:
    first = await source.get(PromptRef(name="triage", version="2"))
    _same("second fetch", await source.get(PromptRef(name="triage", version="2")), first)
    if type(first) is not Prompt:
        raise AssertionError(f"not plain data: {first!r}")


async def _abort(source: PromptSourceShape) -> None:
    controller = AbortController()
    controller.abort()
    reason = controller.signal.reason
    assert reason is not None
    fetched = source.get(PromptRef(name="triage", version="1"), controller.signal)
    await _rejects("aborted fetch", fetched, reason)


_CASES: Sequence[tuple[str, _Check]] = (
    ("version: a name and a version give that entry, its text unmodified, and no label", _version),
    ("label: a name and a label give the version the label points to, with label set", _label),
    ("bare name: a bare name gives a concrete version, whose fetch gives the same text", _bare),
    (
        "missing: an unknown name, version or label rejects with a LugosError coded"
        " prompt_not_found, never another version",
        _missing,
    ),
    (
        "reference: a version and a label together reject with a LugosError coded config_invalid",
        _reference,
    ),
    ("repeat: two fetches of one version are deep-equal and JSON-safe", _repeat),
    ("abort: a fetch with an aborted signal rejects with signal.reason, unwrapped", _abort),
)


def prompt_source_contract(
    make: Callable[[Sequence[PromptEntry]], PromptSourceShape | Awaitable[PromptSourceShape]],
) -> list[ContractCase]:
    """Return the prompt source contract cases.

    `make(prompts)` returns a fresh source holding exactly `prompts`; each case calls it once.
    """

    def case(name: str, check: _Check) -> ContractCase:
        async def run() -> None:
            made = make(_FIXTURE)
            await check(await made if inspect.isawaitable(made) else made)

        return ContractCase(name=name, run=run)

    return [case(name, check) for name, check in _CASES]
