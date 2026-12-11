# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""GenAI metrics as a second fold over a run's events (ADR 0017, section 8).

Each event and the time it was observed, the same as the spans', give the measurements to
record. The runtime records them through the caller's `Meter`.
"""

from collections.abc import Callable, Mapping
from dataclasses import dataclass

from lugos.core import (
    AgentEvent,
    ObjectDelta,
    RunFailed,
    RunFinished,
    RunStarted,
    StepStarted,
    TextDelta,
    ToolCalled,
    ToolResultReported,
    UsageReported,
)

from .spans import AFTER_REPLY, OTHER_TOOL, code_of, refused_name, split

# Instrument names, units and bucket advice of semantic-conventions-genai v0.1.0, copied.
SECONDS = (0.01, 0.02, 0.04, 0.08, 0.16, 0.32, 0.64, 1.28, 2.56, 5.12, 10.24, 20.48, 40.96, 81.92)
TOKENS = (1, 4, 16, 64, 256, 1024, 4096, 16384, 65536, 262144, 1048576, 4194304, 16777216, 67108864)
AGENT_SECONDS = (
    *(0.1, 0.2, 0.4, 0.8, 1.6, 3.2, 6.4, 12.8, 25.6, 51.2, 102.4, 204.8, 409.6),
    *(900, 1800, 3600, 7200, 14400, 43200, 86400),
)
CALLS = (1, 2, 4, 8, 16, 32, 64, 128)
INFERENCE = "gen_ai.client.inference."
DURATION = f"{INFERENCE}duration"
AGENT = "gen_ai.invoke_agent."
TOOL_DURATION = "gen_ai.execute_tool.duration"


@dataclass(frozen=True, slots=True, kw_only=True)
class Instrument:
    """An instrument: a histogram with its bucket advice, or a counter (no buckets)."""

    name: str
    unit: str
    buckets: tuple[float, ...] | None = None


def _counter(name: str) -> Instrument:
    return Instrument(name=f"{INFERENCE}usage.{name}", unit="{token}")


INSTRUMENTS = (
    Instrument(name=DURATION, unit="s", buckets=SECONDS),
    Instrument(name=f"{INFERENCE}time_to_first_chunk", unit="s", buckets=SECONDS),
    Instrument(name=f"{INFERENCE}time_per_output_chunk", unit="s", buckets=SECONDS),
    Instrument(name=f"{INFERENCE}operation.input_tokens", unit="{token}", buckets=TOKENS),
    Instrument(name=f"{INFERENCE}operation.output_tokens", unit="{token}", buckets=TOKENS),
    _counter("input_tokens"),
    _counter("output_tokens"),
    _counter("cache_read.input_tokens"),
    _counter("cache_write.input_tokens"),
    _counter("reasoning.output_tokens"),
    Instrument(name=f"{AGENT}duration", unit="s", buckets=AGENT_SECONDS),
    Instrument(name=f"{AGENT}inference_calls", unit="{inference_call}", buckets=CALLS),
    Instrument(name=f"{AGENT}tool_calls", unit="{tool_call}", buckets=CALLS),
    Instrument(name=TOOL_DURATION, unit="s", buckets=SECONDS),
)
"""The 14 instruments lugos records."""

Labels = Mapping[str, str]


@dataclass(frozen=True, slots=True, kw_only=True)
class Measurement:
    """One value to record on the instrument `name`, with its attributes."""

    name: str
    value: int | float
    attributes: Labels


#: The usage counts and the counters they feed; all but reasoning take the `unknown` modality.
COUNTERS = (
    ("input_tokens", "input_tokens"),
    ("output_tokens", "output_tokens"),
    ("cached_input_tokens", "cache_read.input_tokens"),
    ("cache_write_input_tokens", "cache_write.input_tokens"),
    ("reasoning_tokens", "reasoning.output_tokens"),
)
UNKNOWN = {"gen_ai.token.modality": "unknown"}


@dataclass(slots=True, kw_only=True)
class _Chat:
    """The open model call: when it started and when its last chunk arrived."""

    at: int
    last: int | None = None


@dataclass(frozen=True, slots=True, kw_only=True)
class _Ended:
    """The model call that just ended, held until the next event."""

    seconds: float
    tokens: tuple[Measurement, ...]
    estimated: bool


def metric_fold() -> Callable[[AgentEvent, int], list[Measurement]]:
    """Return the fold of one execution: each call folds one event, observed at `now` in ms.

    Attribute sets: inference and agent, of the values of the `chat` and agent spans, and tool;
    never a run id, a conversation id or a caller attribute. A `run.error` right after a model
    call is that call's own failure, recorded as `error.type` on its duration, when the reply was
    incomplete, or when its usage is estimated and the error is not one the run raises after a
    complete reply. Exact tokens are recorded whatever follows: the provider counted them.
    """
    agent: Labels = {}
    inference: Labels = {}
    started = 0
    steps = 0
    tools = 0
    chat: _Chat | None = None
    ended: _Ended | None = None
    #: When each tool call of this execution started, by call id.
    calls: dict[str, int] = {}

    def fold(event: AgentEvent, now: int) -> list[Measurement]:
        nonlocal agent, inference, started, steps, tools, chat, ended

        def since(at: int) -> float:
            # A clock that steps back gives 0, never a negative duration.
            return max(0, now - at) / 1000

        def measure(name: str, value: float, attributes: Labels | None = None) -> Measurement:
            given = inference if attributes is None else attributes
            return Measurement(name=name, value=value, attributes=given)

        error = None
        if isinstance(event, RunFailed):
            error = event.error.code or event.error.name
        failure = {} if error is None else {"error.type": error}
        measurements: list[Measurement] = []
        if ended is not None:
            failed = error == "model_incomplete" or (ended.estimated and error not in AFTER_REPLY)
            labels = {**inference, **failure} if failed else inference
            measurements += [measure(DURATION, ended.seconds, labels), *ended.tokens]
            ended = None
        match event:
            case RunStarted(agent=name, model=model_id):
                model = {} if model_id is None else {"gen_ai.request.model": split(model_id)[1]}
                provider = {} if model_id is None else {"gen_ai.provider.name": split(model_id)[0]}
                agent = {
                    "gen_ai.operation.name": "invoke_agent",
                    "gen_ai.agent.name": name,
                    **model,
                }
                inference = {"gen_ai.operation.name": "chat", **provider, **model}
                started = now
            case StepStarted():
                steps += 1
                chat = _Chat(at=now)
            case TextDelta() | ObjectDelta():
                if chat is None:
                    return measurements
                if chat.last is None:
                    measurements.append(measure(f"{INFERENCE}time_to_first_chunk", since(chat.at)))
                else:
                    measurements.append(
                        measure(f"{INFERENCE}time_per_output_chunk", since(chat.last))
                    )
                chat.last = now
            case UsageReported(usage=usage):
                # Usage reported by a tool is not an inference; an estimate is not a count.
                if chat is None:
                    return measurements
                counted: list[Measurement] = []
                for key, name in COUNTERS:
                    count: int = getattr(usage, key) or 0
                    modality = {} if key == "reasoning_tokens" else UNKNOWN
                    if count > 0:
                        labels = {**inference, **modality}
                        counted.append(measure(f"{INFERENCE}usage.{name}", count, labels))
                tokens = (
                    measure(f"{INFERENCE}operation.input_tokens", usage.input_tokens),
                    measure(f"{INFERENCE}operation.output_tokens", usage.output_tokens),
                    *counted,
                )
                estimated = usage.estimated
                ended = _Ended(
                    seconds=since(chat.at), tokens=() if estimated else tokens, estimated=estimated
                )
                chat = None
            case ToolCalled(call=call):
                calls[call.call_id] = now
            case ToolResultReported(result=result):
                # A denied call was not executed; a resumed call has no `tool.call` here.
                if result.kind == "denied":
                    return measurements
                tools += 1
                # A name the model made up is model output: `_OTHER` keeps the series bounded.
                refused = refused_name(result.kind, result.output)
                labels = {
                    "gen_ai.tool.name": OTHER_TOOL if refused else result.name,
                    "gen_ai.agent.name": agent.get("gen_ai.agent.name", ""),
                }
                if result.kind == "error":
                    labels["error.type"] = code_of(result.output)
                at = calls.get(result.call_id)
                if at is not None:
                    measurements.append(measure(TOOL_DURATION, since(at), labels))
            case RunFinished() | RunFailed():
                # A model call still open ends with the run, as its span does.
                if chat is not None:
                    measurements.append(measure(DURATION, since(chat.at), {**inference, **failure}))
                chat = None
                measurements += [
                    measure(f"{AGENT}duration", since(started), {**agent, **failure}),
                    measure(f"{AGENT}inference_calls", steps, agent),
                    measure(f"{AGENT}tool_calls", tools, agent),
                ]
            case _:
                pass
        return measurements

    return fold
