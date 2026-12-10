# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""A test agent whose run yields scripted events, as an audited or durable run gives them.

The reference's `agentYielding` of `packages/ag-ui/test/acceptance/claim-release.test.ts`.
"""

from collections.abc import AsyncGenerator, Callable, Sequence

from lugos.core import (
    AbortSignal,
    Agent,
    AgentEvent,
    Approvals,
    ContentPart,
    Conversation,
    ModelPort,
    RunHandle,
    SavePort,
    SerializedRunState,
    event_to_json,
)


class YieldingAgent(Agent):
    """An agent `assistant` whose run first calls `before`, then yields `events`.

    It logs each event's type just before it yields it; with `raises`, `run` raises at once.
    """

    def __init__(
        self,
        events: Sequence[AgentEvent],
        log: list[str],
        before: Callable[[], None] = lambda: None,
        raises: bool = False,
    ) -> None:
        """Keep the script; no model is ever called."""
        self.name = "assistant"
        self._events = events
        self._log = log
        self._before = before
        self._raises = raises

    def run(
        self,
        input: str | Sequence[ContentPart] | None = None,
        *,
        context: object = None,
        signal: AbortSignal | None = None,
        model: ModelPort | None = None,
        resume: SerializedRunState | None = None,
        approvals: Approvals | None = None,
        conversation: Conversation | None = None,
        durable: SavePort | None = None,
    ) -> RunHandle:
        """Return a handle over the scripted events."""
        if self._raises:
            raise RuntimeError("refused")

        async def stream() -> AsyncGenerator[AgentEvent, None]:
            self._before()
            for event in self._events:
                self._log.append(event_type(event))
                yield event

        return RunHandle(stream(), lambda: None)


def event_type(event: AgentEvent) -> str:
    """Return the event's `type`, as its JSON form names it."""
    return str(event_to_json(event)["type"])
