# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""Serve lugos agents to AG-UI clients (ADR 0006; ADR 0024, section 3).

The mapping, the handler, the router over an approval desk, and an ASGI application.

Only the names of `__all__` are public.
"""

from ._domain.events import (
    ActivitySnapshotEvent,
    AguiEvent,
    AguiInterrupt,
    CustomEvent,
    RunErrorEvent,
    RunFinishedEvent,
    RunFinishedOutcome,
    RunStartedEvent,
    StepFinishedEvent,
    StepStartedEvent,
    TextMessageContentEvent,
    TextMessageEndEvent,
    TextMessageStartEvent,
    TokenUsage,
    ToolCallArgsEvent,
    ToolCallEndEvent,
    ToolCallResultEvent,
    ToolCallStartEvent,
    agui_event_to_json,
)
from ._domain.input import AguiMessage, AguiResumeEntry, AguiRunInput
from ._domain.mapping import agui_events
from ._runtime.asgi import AsgiApp, asgi_app
from ._runtime.handler import agui_handler
from ._runtime.options import (
    AguiActivity,
    AguiPending,
    AguiPendingRequest,
    AguiRequestContext,
    AguiResume,
    AguiStart,
    AguiStartContext,
    AguiUnrecorded,
    RecordedInterrupts,
    Serve,
)
from ._runtime.router import AguiApprovals, AguiAssignContext, AguiRefusal, agui_router

__all__ = [
    "ActivitySnapshotEvent",
    "AguiActivity",
    "AguiApprovals",
    "AguiAssignContext",
    "AguiEvent",
    "AguiInterrupt",
    "AguiMessage",
    "AguiPending",
    "AguiPendingRequest",
    "AguiRefusal",
    "AguiRequestContext",
    "AguiResume",
    "AguiResumeEntry",
    "AguiRunInput",
    "AguiStart",
    "AguiStartContext",
    "AguiUnrecorded",
    "AsgiApp",
    "CustomEvent",
    "RecordedInterrupts",
    "RunErrorEvent",
    "RunFinishedEvent",
    "RunFinishedOutcome",
    "RunStartedEvent",
    "Serve",
    "StepFinishedEvent",
    "StepStartedEvent",
    "TextMessageContentEvent",
    "TextMessageEndEvent",
    "TextMessageStartEvent",
    "TokenUsage",
    "ToolCallArgsEvent",
    "ToolCallEndEvent",
    "ToolCallResultEvent",
    "ToolCallStartEvent",
    "agui_event_to_json",
    "agui_events",
    "agui_handler",
    "agui_router",
    "asgi_app",
]
