# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""The router's own rules (ADR 0024, section 3; FR-PRO11), through the package's entry point."""

import asyncio
import dataclasses
from collections.abc import Callable

from lugos.ag_ui import AguiRefusal, AguiStart, AguiStartContext, agui_router
from lugos.core import (
    AbortController,
    ApprovalAnswer,
    ApprovalRecord,
    Budget,
    LugosConfigError,
    define_agent,
)
from lugos.testing import OfflineAsyncTestCase, fake_model

from ..support.client import content_type, read_text, within
from ..support.router import (
    ASK,
    Harness,
    call_turn,
    get_request,
    new_run_body,
    raw_request,
    resolved,
    text_turn,
    tool_turn,
)

NOT_FOUND = (404, "text/plain; charset=utf-8", "Not found.")


def _start(_ctx: AguiStartContext) -> AguiStart:
    return AguiStart(input="Hi")


class RouterTest(OfflineAsyncTestCase):
    """Refusals reported before they are sent, hooks checked at construction, Python's 404s."""

    async def test_refusals(self) -> None:
        """FR-PRO11: given the router with on_refusal, an elicitation answered by another actor
        and a can_answer returning 1, when the resumes are posted, then on_refusal is awaited
        with status, actor, run_id and request_ids before each refusal it reports; the
        elicitation gets 403 before can_answer is asked; and 1 refuses with 403
        """
        order: list[str] = []
        gate = asyncio.Event()

        async def on_refusal(refusal: AguiRefusal) -> None:
            order.append(f"reported {refusal.status}")
            await gate.wait()
            order.append(f"done {refusal.status}")

        reported: list[AguiRefusal] = []

        async def recording(refusal: AguiRefusal) -> None:
            reported.append(refusal)
            await on_refusal(refusal)

        asked_policy: list[str] = []

        def can_answer(actor: str, record: ApprovalRecord, _answer: ApprovalAnswer) -> object:
            asked_policy.append(record.request_id)
            return 1

        h = Harness(tools=["publish"], ask=True, on_refusal=recording)
        h.policy.can_answer = can_answer
        h.next(tool_turn(["publish"]))
        published = await h.new_run("r1")
        h.next(call_turn(("ask", ASK)))
        asked = await h.new_run("r2", actor="alice")
        self.assertEqual((len(published.interrupts), len(asked.interrupts)), (1, 1))
        [p], [e] = published.interrupts, asked.interrupts

        gate.set()
        elicitation = await h.resume([resolved(e, {"action": "decline"})], actor="bob")
        self.assertEqual(elicitation.status, 403)
        self.assertEqual(asked_policy, [])
        gate.clear()
        pending = asyncio.ensure_future(h.resume([resolved(p)]))
        await within(_until(lambda: len(order) == 3), "the report")
        self.assertEqual(order, ["reported 403", "done 403", "reported 403"])
        self.assertFalse(pending.done())
        gate.set()
        one = await within(pending, "the answer")
        self.assertEqual(
            (one.status, await read_text(one)), (403, "The actor may not answer these requests.")
        )
        self.assertEqual(asked_policy, [p])
        self.assertEqual(
            reported,
            [
                AguiRefusal(
                    status=403, actor="bob", run_id=str(asked.lugos_run_id), request_ids=(e,)
                ),
                AguiRefusal(
                    status=403, actor="editor", run_id=str(published.lugos_run_id), request_ids=(p,)
                ),
            ],
        )

    async def test_construction(self) -> None:
        """FR-PRO11: given approvals missing a hook and two agents with one name, when the router
        is built, then each is LugosConfigError
        """
        h = Harness()
        writer = define_agent(name="writer", model=fake_model([]), budget=Budget(max_steps=1))
        for hook in ("desk", "actor", "can_answer", "assign"):
            missing = dataclasses.replace(h.hooks, **{hook: None})
            with self.assertRaises(LugosConfigError):
                agui_router(agents={"writer": writer}, start=_start, approvals=missing)
        with self.assertRaises(LugosConfigError) as raised:
            agui_router(agents={"writer": writer, "copy": writer}, start=_start)
        self.assertEqual(
            str(raised.exception),
            "lugos: two agents are named 'writer'; agent names must be distinct.",
        )

    async def test_prefix_forms(self) -> None:
        """FR-PRO11: given a prefix without its leading slash, or with characters a URL encodes,
        when a run is posted below it, then the router serves it.
        """
        cases = [("ai", "/ai"), ("/é", "/%C3%A9"), ("/a b", "/a%20b"), ("/a%20b", "/a%20b")]
        for prefix, path in cases:
            with self.subTest(prefix=prefix):
                model = fake_model([text_turn("ok")])
                writer = define_agent(name="writer", model=model, budget=Budget(max_steps=1))
                router = agui_router(agents={"writer": writer}, start=_start, prefix=prefix)
                request = raw_request(f"{path}/agents/writer/runs", new_run_body("r1"))
                response = await router(request, AbortController().signal)
                self.assertEqual(response.status, 200)

    async def test_not_found(self) -> None:
        """FR-PRO11: given a router with approvals and one without, when an unmatched path, an
        unmatched method and GET /approvals without approvals are requested, then each gets 404
        Not found. in plain text, and an unknown agent gets 404 Unknown agent.
        """
        writer = define_agent(name="writer", model=fake_model([]), budget=Budget(max_steps=1))
        bare = agui_router(agents={"writer": writer}, start=_start, prefix="/ai")
        h = Harness()
        signal = AbortController().signal
        answers: list[tuple[int, str | None, str]] = []
        requests = [
            (bare, get_request("/ai/approvals", "editor")),
            (bare, raw_request("/agents/writer/runs", new_run_body("r1"))),
            (h.app, raw_request("/agents/writer/runs/extra", new_run_body("r1"))),
            (h.app, get_request("/agents/writer/runs", "editor")),
            (h.app, raw_request("/approvals", new_run_body("r1"), "editor")),
            (bare, raw_request("/ai/agents/nobody/runs", new_run_body("r1"))),
        ]
        for router, request in requests:
            response = await router(request, signal)
            answers.append((response.status, content_type(response), await read_text(response)))
        unknown = (404, "text/plain; charset=utf-8", "Unknown agent.")
        self.assertEqual(answers, [*[NOT_FOUND] * 5, unknown])


async def _until(condition: Callable[[], bool]) -> None:
    while not condition():
        await asyncio.sleep(0)
