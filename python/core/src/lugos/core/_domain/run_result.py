# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""The outcome of a run, folded from its events."""

from collections.abc import Iterable
from dataclasses import dataclass

from .events import AgentEvent, RunFinished, StopReason, UsageReported
from .json import UNSET, Absent, JsonValue
from .usage import ZERO_USAGE, Usage, add_usage, usage_to_json


@dataclass(frozen=True, slots=True, kw_only=True)
class RunResult:
    """The outcome of a run: its output, if any, its summed usage and why it stopped."""

    output: JsonValue | Absent = UNSET
    usage: Usage = ZERO_USAGE
    stop_reason: StopReason | None = None


def result_from_events(events: Iterable[AgentEvent]) -> RunResult:
    """Fold a run's events into its result, so that the result never disagrees with the stream."""
    output: JsonValue | Absent = UNSET
    usage = ZERO_USAGE
    stop_reason: StopReason | None = None
    for event in events:
        match event:
            case UsageReported(usage=reported):
                usage = add_usage(usage, reported)
            case RunFinished(stop_reason=reason, output=finished):
                stop_reason = reason
                if finished is not UNSET:
                    output = finished
            case _:
                pass
    return RunResult(output=output, usage=usage, stop_reason=stop_reason)


def result_to_json(result: RunResult) -> dict[str, JsonValue]:
    """Return the reference's JSON form of a run result."""
    value: dict[str, JsonValue] = {"usage": usage_to_json(result.usage)}
    if result.output is not UNSET:
        value["output"] = result.output
    if result.stop_reason is not None:
        value["stopReason"] = result.stop_reason
    return value
