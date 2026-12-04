# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""The outcome of a run, folded from its events."""

from collections.abc import Iterable
from dataclasses import dataclass

from .events import AgentEvent, Interrupted, RunFailed, RunFinished, StopReason, UsageReported
from .json import UNSET, Absent, JsonObject, JsonValue, put, put_some
from .run_state import SerializedRunState, run_state_to_json
from .serializable_error import SerializableError, serializable_error_to_json
from .usage import ZERO_USAGE, Usage, add_usage, usage_to_json


@dataclass(frozen=True, slots=True, kw_only=True)
class RunResult:
    """The outcome of a run: its output, if any, its summed usage, and how it ended.

    Exactly one of `stop_reason` (from `run.finished`) and `error` (from `run.error`) is set;
    `state` is the state of an interrupted run, from its `interrupt` event.
    """

    output: JsonValue | Absent = UNSET
    usage: Usage = ZERO_USAGE
    stop_reason: StopReason | None = None
    error: SerializableError | None = None
    state: SerializedRunState | None = None


def result_from_events(events: Iterable[AgentEvent]) -> RunResult:
    """Fold a run's events into its result, so that the result never disagrees with the stream."""
    output: JsonValue | Absent = UNSET
    usage = ZERO_USAGE
    stop_reason: StopReason | None = None
    error: SerializableError | None = None
    state: SerializedRunState | None = None
    for event in events:
        match event:
            case UsageReported(usage=reported):
                usage = add_usage(usage, reported)
            case Interrupted(state=interrupted):
                state = interrupted
            case RunFinished(stop_reason=reason, output=finished):
                stop_reason = reason
                if finished is not UNSET:
                    output = finished
            case RunFailed(error=failed):
                error = failed
            case _:
                pass
    return RunResult(output=output, usage=usage, stop_reason=stop_reason, error=error, state=state)


def result_to_json(result: RunResult) -> JsonObject:
    """Return the reference's JSON form of a run result."""
    value: JsonObject = {"usage": usage_to_json(result.usage)}
    put(value, "output", result.output)
    put_some(value, "stopReason", result.stop_reason)
    error, state = result.error, result.state
    put_some(value, "error", None if error is None else serializable_error_to_json(error))
    put_some(value, "state", None if state is None else run_state_to_json(state))
    return value
