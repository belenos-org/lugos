# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""The FastAPI router (ADR 0029, section 2).

Two FastAPI routes over `asgi_app(agui_router(...))`: FastAPI matches the path, runs its
dependencies and describes the routes; every answer, the stream and the disconnect are those of
`lugos.ag_ui`.
"""

from collections.abc import AsyncGenerator, Awaitable, Callable, Mapping, MutableMapping
from contextlib import asynccontextmanager
from urllib.parse import unquote

from fastapi import APIRouter, Request, Response
from lugos.ag_ui import (
    AguiActivity,
    AguiApprovals,
    AguiStart,
    AguiStartContext,
    AsgiApp,
    agui_router,
    asgi_app,
)
from lugos.core import AgentEvent, ConversationStore, HttpResponse, RunnableAgent


def _encoded(raw_path: object, path: str) -> bytes | None:
    """Return the end of `raw_path` that decodes to `path`: the path below the prefix, as sent.

    The prefix may itself hold `/agents/`, so the end is found by its decoded length, counted back
    one `/` at a time: the client chooses the path, and the time must not grow with its square.
    None when the server gives no raw path, or when the client encoded the `/` that starts the
    route.
    """
    if not isinstance(raw_path, bytes):
        return None
    raw = raw_path.split(b"?", 1)[0].decode("latin-1")
    start, left = len(raw), len(path)
    for segment in reversed(raw.split("/")[1:]):
        start -= len(segment) + 1
        left -= len(unquote(segment)) + 1
        if left <= 0:
            break
    return raw[start:].encode("latin-1") if unquote(raw[start:]) == path else None


class _Exchange(Response):
    """Hands the exchange to `app`, at `path` below the prefix.

    A dependency may have read the request body already. It is read through the request that
    FastAPI gave the dependencies, which keeps it, and replayed. The background tasks that they
    added, which FastAPI puts on the response, run once the exchange has ended.
    """

    def __init__(self, app: AsgiApp, request: Request, path: str) -> None:
        super().__init__()
        self._app = app
        self._request = request
        self._path = path

    async def __call__(
        self,
        scope: MutableMapping[str, object],
        receive: Callable[[], Awaitable[MutableMapping[str, object]]],
        send: Callable[[MutableMapping[str, object]], Awaitable[None]],
    ) -> None:
        replayed = False

        async def replay() -> MutableMapping[str, object]:
            nonlocal replayed
            if replayed:
                return await receive()
            replayed = True
            try:
                body = await self._request.body()
            except Exception:
                # The client left before the end of its body, or the body is over FastAPI's limit.
                if await self._request.is_disconnected():
                    return {"type": "http.disconnect"}
                raise
            return {"type": "http.request", "body": body, "more_body": False}

        raw = _encoded(scope.get("raw_path"), self._path)
        below = {**scope, "path": self._path, "raw_path": raw, "root_path": ""}
        await self._app(below, replay, send)
        if self.background is not None:
            await self.background()


def lugos_router(
    *,
    agents: Mapping[str, RunnableAgent],
    start: Callable[
        [AguiStartContext], HttpResponse | AguiStart | Awaitable[HttpResponse | AguiStart]
    ],
    approvals: AguiApprovals | None = None,
    activities: Callable[[AgentEvent], AguiActivity | None] | None = None,
    conversations: ConversationStore | None = None,
) -> APIRouter:
    """Return a router that serves each agent over AG-UI, for `app.include_router(...)`.

    It has `POST /agents/{name}/runs` and, with `approvals`, `GET /approvals`, which answer as
    `lugos.ag_ui.agui_router` does with the same options. The prefix, the dependencies that
    authenticate a caller and the largest body are FastAPI's: `include_router(prefix=...,
    dependencies=[...], max_body_size=...)`. A dependency runs before any hook given here. The
    URL a hook receives has no prefix.

    When the application shuts down, the router waits for the runs it still serves before the
    application's own lifespan closes. Raises `LugosConfigError` as `agui_router` does.
    """
    app = asgi_app(
        agui_router(
            agents=agents,
            start=start,
            approvals=approvals,
            activities=activities,
            conversations=conversations,
        )
    )

    async def shutdown() -> Mapping[str, object]:
        return {"type": "lifespan.shutdown"}

    async def ignore(_message: MutableMapping[str, object]) -> None:
        return None

    @asynccontextmanager
    async def lifespan(_app: object) -> AsyncGenerator[None]:
        yield
        await app({"type": "lifespan"}, shutdown, ignore)

    async def run_agent(name: str, request: Request) -> Response:
        return _Exchange(app, request, f"/agents/{name}/runs")

    async def list_approvals(request: Request) -> Response:
        return _Exchange(app, request, "/approvals")

    router = APIRouter(lifespan=lifespan)
    # `:path`, since FastAPI matches the decoded path and a name may hold an encoded `/`.
    router.add_api_route(
        "/agents/{name:path}/runs",
        run_agent,
        methods=["POST"],
        response_class=Response,
        responses={200: {"description": "AG-UI events.", "content": {"text/event-stream": {}}}},
    )
    if approvals is not None:
        router.add_api_route(
            "/approvals",
            list_approvals,
            methods=["GET"],
            response_class=Response,
            responses={200: {"description": "The queue.", "content": {"application/json": {}}}},
        )
    return router
