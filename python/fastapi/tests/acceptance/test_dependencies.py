# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""FastAPI's dependencies in front of the routes (ADR 0029, section 2): FR-PLG4."""

import json
from collections.abc import Awaitable, Callable
from typing import Annotated

from fastapi import BackgroundTasks, Body, Depends, FastAPI, HTTPException, Request
from lugos.testing import OfflineAsyncTestCase, fake_model

from ..support.agents import (
    HangingModel,
    Served,
    call_turn,
    interrupt_of,
    resume_body,
    run_body,
    text_turn,
)
from ..support.client import open_exchange, request, within

RUNS = "/agents/writer/runs"


def application(served: Served, dependency: Callable[..., Awaitable[None]]) -> FastAPI:
    """Return an application whose agent routes are behind `dependency`."""
    app = FastAPI()
    app.include_router(served.router(), dependencies=[Depends(dependency)])
    return app


class DependenciesTest(OfflineAsyncTestCase):
    """A dependency decides who reaches the agents, and may read the body."""

    async def test_refused(self) -> None:
        """FR-PLG4: given a dependency that refuses the caller, when a run, a resume and a queue
        read are sent, then each gets the dependency's answer, no lugos hook is called and no
        request body is read
        """

        async def refuse() -> None:
            raise HTTPException(401, "Who are you?")

        served = Served()
        app = application(served, refuse)
        for method, path, body in (
            ("POST", RUNS, run_body("r1")),
            ("POST", RUNS, resume_body("r2", "request-1")),
            ("GET", "/approvals", ""),
        ):
            with self.subTest(method=method, body=body):
                got = await request(app, path, body, method=method)
                self.assertEqual(
                    (got.status, json.loads(got.text)), (401, {"detail": "Who are you?"})
                )
                self.assertEqual(got.read, 0)
        self.assertEqual(served.log, [])

    async def test_accepted(self) -> None:
        """FR-PLG4: given a dependency that accepts the caller, one that reads the request body
        and one that declares a body, when a run, a queue read and a resume are sent through each,
        then each is served once, with the body sent
        """
        seen: list[object] = []

        async def accept() -> None:
            seen.append("accepted")

        async def read(request: Request) -> None:
            seen.append(len(await request.body()))

        async def declare(body: Annotated[dict[str, object] | None, Body()] = None) -> None:
            seen.append(body and body["runId"])

        for dependency in (accept, read, declare):
            with self.subTest(dependency.__name__):
                seen.clear()
                served = Served()
                served.models = [
                    fake_model([call_turn("publish")]),
                    fake_model([text_turn("Done.")]),
                ]
                app = application(served, dependency)
                first = await request(app, RUNS, run_body("r1"))
                self.assertEqual(first.status, 200, first.text)
                queue = await request(app, "/approvals", method="GET")
                self.assertEqual((queue.status, len(json.loads(queue.text))), (200, 1))
                asked = interrupt_of([dict(frame) for frame in first.frames])
                second = await request(app, RUNS, resume_body("r2", asked))
                self.assertEqual((second.status, second.types[-1]), (200, "RUN_FINISHED"))
                self.assertEqual(served.bodies, ["r1", "r2"])
                self.assertEqual(served.log.count("published"), 1)
                self.assertEqual(len(seen), 3)

    async def test_background_tasks(self) -> None:
        """given a dependency that adds a background task, when a run is sent, then the task runs
        once, after the whole answer, as on any FastAPI route
        """
        served = Served()
        served.models = [fake_model([text_turn("Hello.")])]
        seen: list[object] = []

        async def audit(tasks: BackgroundTasks) -> None:
            tasks.add_task(lambda: seen.append(exchange.types[-1]))

        exchange, answered = open_exchange(application(served, audit), RUNS, run_body("r1"))
        await within(answered, "the end of the exchange")
        self.assertEqual((exchange.status, seen), (200, ["RUN_FINISHED"]))

    async def test_disconnect(self) -> None:
        """FR-PLG4: given a dependency that read the request body, when the client of a new run
        leaves, then the run's model call is aborted
        """

        async def read(request: Request) -> None:
            await request.body()

        served = Served()
        model = HangingModel()
        served.models = [model]
        exchange, answered = open_exchange(application(served, read), RUNS, run_body("r1"))
        await within(model.waiting.wait(), "the model call")
        exchange.leave()
        await within(model.aborted.wait(), "the abort")
        await within(answered, "the end of the exchange")
        self.assertEqual(exchange.status, 200)

    async def test_client_gone_during_upload(self) -> None:
        """given a client that leaves before the end of its body, when the run is sent, then
        nothing is answered, no hook is called and nothing raises
        """

        async def accept() -> None:
            return None

        served = Served()
        exchange, answered = open_exchange(
            application(served, accept), RUNS, run_body("r1"), whole=False
        )
        exchange.leave()
        await within(answered, "the end of the exchange")
        self.assertEqual((exchange.sent, served.log), ([], []))
