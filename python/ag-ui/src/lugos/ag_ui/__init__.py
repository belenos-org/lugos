# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""Serve lugos agents to AG-UI clients (ADR 0006; ADR 0024, section 3).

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

__all__ = [
    "ActivitySnapshotEvent",
    "AguiActivity",
    "AguiEvent",
    "AguiInterrupt",
    "AguiMessage",
    "AguiPending",
    "AguiPendingRequest",
    "AguiRequestContext",
    "AguiResume",
    "AguiResumeEntry",
    "AguiRunInput",
    "AguiStart",
    "AguiStartContext",
    "AguiUnrecorded",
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
]
