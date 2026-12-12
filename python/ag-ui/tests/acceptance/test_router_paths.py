# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/elysia/test/acceptance/router.test.ts
"""The paths, methods and construction errors of a router with no web framework (ADR 0006,
amendment 2026-12-12), as the reference's `aguiRouter` has them.
"""

import dataclasses

from lugos.ag_ui import AguiStart, AguiStartContext, agui_router
from lugos.core import AbortController, Agent, Budget, HttpRequest, LugosConfigError, define_agent
from lugos.testing import OfflineAsyncTestCase, fake_model

from ..support.client import read_text
from ..support.router import Harness, get_request, new_run_body, raw_request, text_turn

NOT_FOUND = (404, "Not found.")
UNKNOWN = (404, "Unknown agent.")


def _start(_ctx: AguiStartContext) -> AguiStart:
    return AguiStart(input="Hi")


def _agent(name: str) -> Agent:
    model = fake_model([text_turn("ok")])
    return define_agent(name=name, model=model, budget=Budget(max_steps=1))


class RouterPathsTest(OfflineAsyncTestCase):
    """What the router matches, and what it refuses when it is built."""

    async def test_paths(self) -> None:
        """given a prefix, encoded agent names, other paths and other methods, when the router
        receives them, then each name is decoded once, an encoded slash kept as the plugin
        keeps it, an unknown or undecodable name gets 404 Unknown agent. and anything else 404
        Not found.
        """
        router = agui_router(
            agents={"x?y": _agent("one"), "a%41": _agent("two"), "a%2Fb": _agent("three")},
            start=_start,
            prefix="/ai",
        )
        cases: list[tuple[str, str, tuple[int, str] | None]] = [
            ("/ai/agents/x%3Fy/runs?from=page", "POST", None),
            ("/ai/agents/a%2541/runs", "POST", None),
            ("/ai/agents/a%2Fb/runs", "POST", None),
            ("/ai/agents/a%252Fb/runs", "POST", None),
            ("/ai/agents/a%2fb/runs", "POST", UNKNOWN),
            ("/ai/agents/aA/runs", "POST", UNKNOWN),
            ("/ai/agents/%zz/runs", "POST", UNKNOWN),
            ("/ai/agents/constructor/runs", "POST", UNKNOWN),
            ("/agents/x%3Fy/runs", "POST", NOT_FOUND),
            ("/aigents/x%3Fy/runs", "POST", NOT_FOUND),
            ("/ai/agents/a/b/runs", "POST", NOT_FOUND),
            ("/ai/agents/x%3Fy/runs", "GET", NOT_FOUND),
            ("/ai/agents/x%3Fy/runs", "PUT", NOT_FOUND),
            # Without approvals there is no queue.
            ("/ai/approvals", "GET", NOT_FOUND),
        ]
        for path, method, refused in cases:
            with self.subTest(path=path, method=method):
                request = dataclasses.replace(raw_request(path, new_run_body("r1")), method=method)
                response = await router(request, AbortController().signal)
                text = await read_text(response)
                if refused is None:
                    self.assertEqual(response.status, 200)
                else:
                    self.assertEqual((response.status, text), refused)

    async def test_prefix_forms(self) -> None:
        """given a prefix without its leading slash, or with characters a URL encodes, when a run
        is posted below it, then the router serves it as the plugin does
        """
        cases = [("ai", "/ai"), ("/é", "/%C3%A9"), ("/a b", "/a%20b"), ("/a%20b", "/a%20b")]
        for prefix, path in cases:
            with self.subTest(prefix=prefix):
                router = agui_router(
                    agents={"writer": _agent("writer")}, start=_start, prefix=prefix
                )
                request = raw_request(f"{path}/agents/writer/runs", new_run_body("r1"))
                response = await router(request, AbortController().signal)
                self.assertEqual(response.status, 200)

    async def test_queue_methods(self) -> None:
        """given approvals, when the queue path is requested with another method, then the router
        answers 404 Not found. and never asks for the actor
        """
        h = Harness()
        asked: list[HttpRequest] = []

        def actor(request: HttpRequest) -> str:
            asked.append(request)
            return "editor"

        h.policy.actor = actor
        for method in ("POST", "PUT", "DELETE"):
            with self.subTest(method=method):
                request = dataclasses.replace(get_request("/approvals", "editor"), method=method)
                response = await h.app(request, AbortController().signal)
                self.assertEqual((response.status, await read_text(response)), NOT_FOUND)
        self.assertEqual(asked, [])

    async def test_construction(self) -> None:
        """given approvals missing a hook, an onRefusal that is not a function or two agents with
        one name, when the router is built, then it throws the LugosConfigError the plugin throws
        """
        hooks = Harness().hooks
        writer = {"writer": _agent("writer")}
        for wrong, named in (({"assign": None}, "assign"), ({"on_refusal": "log"}, "onRefusal")):
            with self.subTest(wrong=wrong):
                with self.assertRaises(LugosConfigError) as caught:
                    approvals = dataclasses.replace(hooks, **wrong)
                    agui_router(agents=writer, start=_start, approvals=approvals)
                self.assertIn(named, str(caught.exception))
        twins = {"first": _agent("twin"), "second": _agent("twin")}
        with self.assertRaises(LugosConfigError) as caught:
            agui_router(agents=twins, start=_start)
        self.assertIn("two agents are named 'twin'", str(caught.exception))
