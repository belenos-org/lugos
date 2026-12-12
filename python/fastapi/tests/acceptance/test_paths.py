# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""Paths, the body limit and the OpenAPI document (ADR 0029, section 2): FR-PLG7."""

import json
import time

from fastapi import FastAPI
from lugos.ag_ui import AguiStart, AguiStartContext
from lugos.fastapi import lugos_router
from lugos.testing import OfflineAsyncTestCase, fake_model

from ..support.agents import Served, run_body, text_turn
from ..support.client import request

PREFIX = "/v1/agents/team"
"""A prefix that itself holds `/agents/`."""


class PathsTest(OfflineAsyncTestCase):
    """The path below the prefix reaches the router as the client sent it."""

    async def test_names(self) -> None:
        """FR-PLG7: given agents named `x?y`, `a%2Fb` and `b`, when runs are sent under a prefix
        that itself contains `/agents/`, to `x%3Fy`, `a%2Fb`, `%zz`, `%ff` and `a/b`, then each
        answers as agui_router does, `a/b` with 404 and never agent `b`, with or without the
        server's raw path or a root path
        """
        served = Served()
        names = ("x?y", "a%2Fb", "b")
        urls: list[str] = []

        def start(ctx: AguiStartContext) -> AguiStart:
            urls.append(ctx.request.url)
            return AguiStart(input="Hello", model=fake_model([text_turn("Hello.")]))

        app = FastAPI()
        app.include_router(
            lugos_router(agents={name: served.agent(name) for name in names}, start=start),
            prefix=PREFIX,
        )
        for sent, status in (
            ("x%3Fy", 200),
            ("a%2Fb", 200),
            ("b", 200),
            ("%zz", 404),
            ("%ff", 404),
            ("a/b", 404),
            ("b/runs/agents/b", 404),
        ):
            for root_path in ("", "/proxy"):
                with self.subTest(sent=sent, root_path=root_path):
                    urls.clear()
                    path = f"{root_path}{PREFIX}/agents/{sent}/runs"
                    got = await request(app, path, run_body("r1"), root_path=root_path)
                    self.assertEqual(got.status, status, got.text)
                    expected = [f"http://lugos.test:80/agents/{sent}/runs"]
                    self.assertEqual(urls, expected if status == 200 else [])
                    if status == 404:
                        self.assertEqual(
                            got.text, "Unknown agent." if "/" not in sent else "Not found."
                        )

    async def test_host(self) -> None:
        """given a `Host` that holds the path of another agent, when a run is sent, then the agent
        FastAPI matched runs, so that a dependency on its path cannot be bypassed
        """
        served = Served()
        urls: list[str] = []

        def start(ctx: AguiStartContext) -> AguiStart:
            urls.append(ctx.request.url)
            return AguiStart(input="Hello", model=fake_model([text_turn("Hello.")]))

        app = FastAPI()
        agents = {name: served.agent(name) for name in ("public", "payroll")}
        app.include_router(lugos_router(agents=agents, start=start), prefix=PREFIX)
        headers = {"content-type": "application/json", "host": "shop.test/agents/payroll/runs?"}
        got = await request(app, f"{PREFIX}/agents/public/runs", run_body("r1"), headers=headers)
        self.assertEqual((got.status, urls), (200, ["http://lugos.test:80/agents/public/runs"]))

    async def test_mounted_at_agents(self) -> None:
        """given an application that a server mounts at `/agents`, when a run is sent, then the
        mount is not taken off the route below it
        """
        served = Served()
        served.models = [fake_model([text_turn("Hello.")])]
        app = FastAPI()
        app.include_router(served.router())
        path = "/agents/agents/writer/runs"
        got = await request(app, path, run_body("r1"), root_path="/agents")
        self.assertEqual((got.status, served.bodies), (200, ["r1"]))

    async def test_long_paths(self) -> None:
        """given paths of 60 KB with many encoded characters, when runs are sent, then each is
        refused in time that grows with its length, not with its square: no client holds the
        event loop
        """
        served = Served()
        app = FastAPI()
        app.include_router(served.router(), prefix="/open")
        for path in (
            "/open%2Fagents" + "/%41" * 15_000 + "/runs",
            "/open/agents" + "/%41" * 15_000 + "/runs",
            "/open/agents" + "/a" * 15_000 + "%41" * 10_000 + "/runs",
        ):
            with self.subTest(path[:24]):
                before = time.process_time()
                got = await request(app, path, run_body("r1"))
                self.assertEqual((got.status, served.log), (404, []))
                self.assertLess(time.process_time() - before, 1)

    async def test_no_raw_path(self) -> None:
        """given a server that gives no raw path, when a run is sent to `b`, then it is served"""
        served = Served()
        served.models = [fake_model([text_turn("Hello.")])]
        app = FastAPI()
        app.include_router(served.router(), prefix=PREFIX)
        path = f"{PREFIX}/agents/writer/runs"
        got = await request(app, path, run_body("r1"), raw_path=False)
        self.assertEqual((got.status, served.bodies), (200, ["r1"]))

    async def test_body_limit(self) -> None:
        """FR-PLG7: given `max_body_size` on include_router, when a larger body is sent, declared
        or not, then it answers 413 and no hook is called
        """
        served = Served()
        app = FastAPI()
        app.include_router(served.router(), prefix=PREFIX, max_body_size=20)
        body = run_body("r1")
        for declared in ({}, {"content-length": str(len(body))}):
            headers = {"content-type": "application/json", **declared}
            got = await request(app, f"{PREFIX}/agents/writer/runs", body, headers=headers)
            self.assertEqual((got.status, served.log), (413, []))

    async def test_document(self) -> None:
        """FR-PLG7: given routers with and without approvals, when the OpenAPI document is read,
        then it holds both routes of the first, the runs only of the second, and the queue's path
        is unknown without approvals
        """
        served = Served()
        app = FastAPI()
        app.include_router(served.router(), prefix="/with")
        app.include_router(
            lugos_router(agents={"writer": served.agent()}, start=served.start), prefix="/without"
        )
        document = json.loads((await request(app, "/openapi.json", method="GET")).text)
        self.assertEqual(
            {path: sorted(methods) for path, methods in document["paths"].items()},
            {
                "/with/agents/{name}/runs": ["post"],
                "/with/approvals": ["get"],
                "/without/agents/{name}/runs": ["post"],
            },
        )
        self.assertEqual((await request(app, "/without/approvals", method="GET")).status, 404)
