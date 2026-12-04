# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""The core of lugos: agents, runs and their events. Only the names of `__all__` are public."""

from ._domain.budget import Budget
from ._domain.errors import LugosError
from ._domain.events import (
    AgentEvent,
    RunFinished,
    RunStarted,
    StepStarted,
    StopReason,
    TextDelta,
    UsageReported,
    event_from_json,
    event_to_json,
)
from ._domain.json import UNSET, Absent, JsonValue, Unset
from ._domain.messages import Message, SystemMessage, TextPart, UserMessage
from ._domain.model_call import (
    FinishPart,
    FinishReason,
    ModelRequest,
    ModelStreamPart,
    TextDeltaPart,
    stream_part_from_json,
    stream_part_to_json,
)
from ._domain.run_result import RunResult, result_from_events, result_to_json
from ._domain.usage import ReportedUsage, Usage, add_usage, usage_from_json, usage_to_json
from ._ports.clock import IdGen
from ._ports.model import ModelPort
from ._runtime.agent import Agent, define_agent
from ._runtime.ids import random_ids
from ._runtime.run_handle import RunHandle

__all__ = [
    "UNSET",
    "Absent",
    "Agent",
    "AgentEvent",
    "Budget",
    "FinishPart",
    "FinishReason",
    "IdGen",
    "JsonValue",
    "LugosError",
    "Message",
    "ModelPort",
    "ModelRequest",
    "ModelStreamPart",
    "ReportedUsage",
    "RunFinished",
    "RunHandle",
    "RunResult",
    "RunStarted",
    "StepStarted",
    "StopReason",
    "SystemMessage",
    "TextDelta",
    "TextDeltaPart",
    "TextPart",
    "Unset",
    "Usage",
    "UsageReported",
    "UserMessage",
    "add_usage",
    "define_agent",
    "event_from_json",
    "event_to_json",
    "random_ids",
    "result_from_events",
    "result_to_json",
    "stream_part_from_json",
    "stream_part_to_json",
    "usage_from_json",
    "usage_to_json",
]
