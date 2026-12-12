# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# lugos.fastapi: the declarations of __all__, from pyright --createstub (FR-LANG16).

# lugos_router (lugos.fastapi._runtime.router)
def lugos_router(*, agents: Mapping[str, RunnableAgent], start: Callable[[AguiStartContext], HttpResponse | AguiStart | Awaitable[HttpResponse | AguiStart]], approvals: AguiApprovals | None = ..., activities: Callable[[AgentEvent], AguiActivity | None] | None = ..., conversations: ConversationStore | None = ...) -> APIRouter:
    """Return a router that serves each agent over AG-UI, for `app.include_router(...)`.

    It has `POST /agents/{name}/runs` and, with `approvals`, `GET /approvals`, which answer as
    `lugos.ag_ui.agui_router` does with the same options. The prefix, the dependencies that
    authenticate a caller and the largest body are FastAPI's: `include_router(prefix=...,
    dependencies=[...], max_body_size=...)`. A dependency runs before any hook given here. The
    URL a hook receives has no prefix.

    When the application shuts down, the router waits for the runs it still serves before the
    application's own lifespan closes. Raises `LugosConfigError` as `agui_router` does.
    """
    ...
