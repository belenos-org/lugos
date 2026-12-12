# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""Task: plug agents into a FastAPI application, behind its own authentication.

`lugos_router` returns an `APIRouter`: `app.include_router(router, prefix=..., dependencies=...)`
adds one AG-UI route per agent. A FastAPI dependency refuses a caller before any agent runs.
Here a few lines play the ASGI server; in production, run `uvicorn module:app`.
"""

import asyncio
import json
from collections.abc import MutableMapping
from typing import Annotated

from fastapi import Depends, FastAPI, Header, HTTPException
from lugos.ag_ui import AguiStart, AguiStartContext
from lugos.core import Budget, FinishPart, FinishReason, TextDeltaPart, define_agent
from lugos.fastapi import lugos_router
from lugos.testing import OfflineAsyncTestCase, fake_model


async def post(app: FastAPI, path: str, authorization: str) -> tuple[object, str]:
    """Play an ASGI server for one POST of a new run: the status and the body."""
    body = json.dumps({"threadId": "thread-1", "runId": "run-1", "messages": []}).encode()
    incoming: list[MutableMapping[str, object]] = [{"type": "http.request", "body": body}]
    sent: list[MutableMapping[str, object]] = []

    async def receive() -> MutableMapping[str, object]:
        if incoming:
            return incoming.pop(0)
        await asyncio.Event().wait()  # the client stays until the answer ends
        return {"type": "http.disconnect"}

    async def send(message: MutableMapping[str, object]) -> None:
        sent.append(message)

    headers = [
        (b"content-type", b"application/json"),
        (b"authorization", authorization.encode()),
    ]
    scope: MutableMapping[str, object] = {
        "type": "http",
        "method": "POST",
        "path": path,
        "query_string": b"",
        "headers": headers,
    }
    await asyncio.wait_for(app(scope, receive, send), 5)
    chunks = [message.get("body") for message in sent[1:]]
    text = b"".join(chunk for chunk in chunks if isinstance(chunk, bytes)).decode()
    return sent[0]["status"], text


class PlugAgentsIntoAFastapiApplicationTest(OfflineAsyncTestCase):
    """The agent routes of a FastAPI application, guarded by its dependency."""

    async def test_plug(self) -> None:
        """given an agent behind a dependency that checks a token, when a caller without the token
        and one with it post a run, then the first gets 401 and the agent does not run, and the
        second reads the run's events
        """
        stop = FinishPart(finish_reason=FinishReason(unified="stop"))
        model = fake_model([[TextDeltaPart(delta="Opens at 8:00."), stop]])
        harbour = define_agent(name="harbour", model=model, budget=Budget(max_steps=2))

        def start(_ctx: AguiStartContext) -> AguiStart:
            return AguiStart(input="When does the harbour open?")

        async def authenticate(authorization: Annotated[str, Header()]) -> None:
            if authorization != "Bearer demo":
                raise HTTPException(401, "Unknown token.")

        app = FastAPI()
        app.include_router(
            lugos_router(agents={"harbour": harbour}, start=start),
            prefix="/lugos",
            dependencies=[Depends(authenticate)],
        )

        refused = await post(app, "/lugos/agents/harbour/runs", "Bearer other")
        self.assertEqual(refused, (401, '{"detail":"Unknown token."}'))
        self.assertEqual(len(model.requests), 0)

        status, text = await post(app, "/lugos/agents/harbour/runs", "Bearer demo")
        types = [json.loads(frame[6:])["type"] for frame in text.split("\n\n") if frame]
        self.assertEqual((status, types[0], types[-1]), (200, "RUN_STARTED", "RUN_FINISHED"))
