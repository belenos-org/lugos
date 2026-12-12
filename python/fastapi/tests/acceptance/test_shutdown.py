# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""The application's shutdown waits for the runs it still serves (ADR 0029, section 2): FR-PLG6."""

import asyncio
import contextlib
from collections.abc import AsyncGenerator

from fastapi import APIRouter, FastAPI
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
from ..support.client import open_exchange, request, running, within


def application(served: Served, *, nested: bool) -> tuple[FastAPI, str]:
    """Return an application with a lifespan of its own, and the path of the runs."""

    @contextlib.asynccontextmanager
    async def lifespan(_app: FastAPI) -> AsyncGenerator[None]:
        served.log.append("opened")
        yield
        served.log.append("closed")

    app = FastAPI(lifespan=lifespan)
    if nested:
        outer = APIRouter(prefix="/outer")
        outer.include_router(served.router(), prefix="/inner")
        app.include_router(outer)
        return app, "/outer/inner/agents/writer/runs"
    app.include_router(served.router())
    return app, "/agents/writer/runs"


class ShutdownTest(OfflineAsyncTestCase):
    """No approved tool is cut off by a shutdown."""

    async def test_resumed_run(self) -> None:
        """FR-PLG6: given a resumed run whose approved tool waits, its client gone, behind a router
        included directly and one nested in another router, when the application shuts down, then
        the tool returns and the run ends before the application's own lifespan closes
        """
        for nested in (False, True):
            with self.subTest(nested=nested):
                served = Served()
                served.gate.clear()
                served.models = [
                    fake_model([call_turn("publish")]),
                    last := fake_model([text_turn("Done.")]),
                ]
                app, runs = application(served, nested=nested)
                async with running(app) as stop:
                    first = await request(app, runs, run_body("r1"))
                    self.assertEqual(first.status, 200, first.text)
                    asked = interrupt_of([dict(frame) for frame in first.frames])
                    exchange, answered = open_exchange(app, runs, resume_body("r2", asked))
                    await within(served.started.wait(), "the approved tool")
                    exchange.leave()
                    await within(answered, "the end of the exchange")
                    stopped = stop()
                    for _ in range(20):
                        await asyncio.sleep(0)
                    self.assertNotIn("closed", served.log)
                    served.gate.set()
                    await within(stopped, "the shutdown")
                self.assertEqual(served.log[-2:], ["published", "closed"])
                self.assertEqual(len(last.requests), 1)

    async def test_new_run(self) -> None:
        """FR-PLG6: given a new run whose client left, when the application shuts down, then the
        run was cancelled and the shutdown does not wait for its model
        """
        served = Served()
        model = HangingModel()
        served.models = [model]
        app, runs = application(served, nested=False)
        async with running(app) as stop:
            exchange, answered = open_exchange(app, runs, run_body("r1"))
            await within(model.waiting.wait(), "the model call")
            exchange.leave()
            await within(answered, "the end of the exchange")
            await within(stop(), "the shutdown")
        self.assertTrue(model.aborted.is_set())
        self.assertEqual(served.log[-1], "closed")
