# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""The vendored fixtures of `open-telemetry/semantic-conventions-genai` at the tag `v0.1.0`.

Copied from the reference's `test/support/` (conventions, usage details, evaluation event and
the 14 instruments), with the file and line of each row. Each conditionally required attribute
is marked: `set` (lugos sets it on every such span of a run that has the value), `on error` (set
only when the operation ended in an error) or `omitted`, with the reason.
"""

from dataclasses import dataclass
from typing import Literal

SOURCE = {
    "repository": "https://github.com/open-telemetry/semantic-conventions-genai",
    "tag": "v0.1.0",
    "status": "Development",
}


@dataclass(frozen=True, kw_only=True)
class ConventionAttribute:
    """One attribute of a span type, and what lugos does with it."""

    name: str
    requirement: Literal["Required", "Conditionally Required"]
    line: int
    lugos: Literal["set", "on error", "omitted"]
    reason: str = ""


@dataclass(frozen=True, kw_only=True)
class ConventionSpan:
    """A span type of the conventions: its file, name pattern, kind and attributes."""

    type: str
    file: str
    name: tuple[str, int]
    kind: tuple[Literal["INTERNAL", "CLIENT"], int]
    attributes: tuple[ConventionAttribute, ...]


def _row(
    name: str,
    line: int,
    lugos: Literal["set", "on error", "omitted"],
    reason: str = "",
    *,
    required: bool = False,
) -> ConventionAttribute:
    requirement: Literal["Required", "Conditionally Required"] = (
        "Required" if required else "Conditionally Required"
    )
    return ConventionAttribute(
        name=name, requirement=requirement, line=line, lugos=lugos, reason=reason
    )


NOT_IN_LUGOS = "not in lugos's model request or events"
DEFERRED = "deferred: lugos does not tell text from JSON output in events"

INVOKE_AGENT = ConventionSpan(
    type="gen_ai.invoke_agent.internal",
    file="docs/gen-ai/gen-ai-agent-spans.md",
    name=("{gen_ai.operation.name} {gen_ai.agent.name}", 213),
    kind=("INTERNAL", 219),
    attributes=(
        _row("gen_ai.operation.name", 233, "set", required=True),
        _row("error.type", 234, "on error"),
        _row("gen_ai.agent.description", 235, "omitted", "lugos agents have no description"),
        _row("gen_ai.agent.name", 236, "set"),
        _row("gen_ai.conversation.id", 237, "set"),
        _row("gen_ai.data_source.id", 238, "omitted", NOT_IN_LUGOS),
        _row("gen_ai.output.type", 239, "omitted", DEFERRED),
        _row("gen_ai.request.choice.count", 240, "omitted", NOT_IN_LUGOS),
        _row("gen_ai.request.seed", 241, "omitted", NOT_IN_LUGOS),
    ),
)

CHAT = ConventionSpan(
    type="gen_ai.client.inference",
    file="docs/gen-ai/client-inference.md",
    name=("{gen_ai.operation.name} {gen_ai.request.model}", 65),
    kind=("CLIENT", 53),
    attributes=(
        _row("gen_ai.operation.name", 77, "set", required=True),
        _row("gen_ai.provider.name", 78, "set", required=True),
        _row("error.type", 79, "on error"),
        _row("gen_ai.conversation.id", 80, "set"),
        _row("gen_ai.output.type", 81, "omitted", DEFERRED),
        _row("gen_ai.prompt.name", 82, "set"),
        _row("gen_ai.prompt.version", 83, "set"),
        _row("gen_ai.request.choice.count", 84, "omitted", NOT_IN_LUGOS),
        _row("gen_ai.request.model", 85, "set"),
        _row("gen_ai.request.seed", 86, "omitted", NOT_IN_LUGOS),
        _row("gen_ai.request.stream", 87, "set"),
        _row("gen_ai.request.top_k", 88, "omitted", NOT_IN_LUGOS),
        _row(
            "server.port",
            89,
            "omitted",
            "required only with server.address; the model port's endpoint is not in events",
        ),
    ),
)

EXECUTE_TOOL = ConventionSpan(
    type="gen_ai.execute_tool",
    file="docs/gen-ai/execute-tool.md",
    name=("execute_tool {gen_ai.tool.name}", 58),
    kind=("INTERNAL", 60),
    attributes=(
        _row("gen_ai.operation.name", 74, "set", required=True),
        _row("gen_ai.tool.name", 75, "set", required=True),
        _row("error.type", 76, "on error"),
        _row("gen_ai.agent.name", 77, "set"),
        _row("gen_ai.conversation.id", 78, "set"),
        _row("gen_ai.tool.call.id", 79, "set"),
    ),
)

CONTENT_KEYS = (
    "gen_ai.input.messages",
    "gen_ai.output.messages",
    "gen_ai.system_instructions",
    "gen_ai.tool.call.arguments",
    "gen_ai.tool.call.result",
)
"""The content attributes the option governs (`gen-ai-spans.md`, "Content capture")."""

USAGE_DETAILS_FILE = "docs/gen-ai/client-inference.md"
CACHE_READ = ("gen_ai.usage.cache_read.input_tokens", 106)
CACHE_WRITE = ("gen_ai.usage.cache_write.input_tokens", 107)
REASONING = ("gen_ai.usage.reasoning.output_tokens", 113)
"""The recommended usage-detail attributes of the inference span (FR-RES28), name and line."""

EVALUATION_EVENT_AT = ("model/gen-ai/events.yaml", 75)
EVALUATION_EVENT = {
    "name": "gen_ai.evaluation.result",
    "error_type": "error.type",
    "evaluation_name": "gen_ai.evaluation.name",
    "score_value": "gen_ai.evaluation.score.value",
    "score_label": "gen_ai.evaluation.score.label",
    "explanation": "gen_ai.evaluation.explanation",
    "response_id": "gen_ai.response.id",
    "other_error": "_OTHER",
}
"""The event `gen_ai.evaluation.result` and its attributes (FR-EVL12), from `events.yaml`."""

SECONDS = [0.01, 0.02, 0.04, 0.08, 0.16, 0.32, 0.64, 1.28, 2.56, 5.12, 10.24, 20.48, 40.96, 81.92]
TOKENS = [4**power for power in range(14)]
AGENT_SECONDS = [
    *(0.1, 0.2, 0.4, 0.8, 1.6, 3.2, 6.4, 12.8, 25.6, 51.2, 102.4, 204.8, 409.6),
    *(900, 1800, 3600, 7200, 14400, 43200, 86400),
]
CALLS = [2**power for power in range(8)]
_USAGE = "gen_ai.client.inference.usage."

INSTRUMENTS: list[tuple[str, Literal["histogram", "counter"], str, list[float] | None]] = [
    ("gen_ai.client.inference.duration", "histogram", "s", SECONDS),
    ("gen_ai.client.inference.time_to_first_chunk", "histogram", "s", SECONDS),
    ("gen_ai.client.inference.time_per_output_chunk", "histogram", "s", SECONDS),
    ("gen_ai.client.inference.operation.input_tokens", "histogram", "{token}", [*TOKENS]),
    ("gen_ai.client.inference.operation.output_tokens", "histogram", "{token}", [*TOKENS]),
    (f"{_USAGE}input_tokens", "counter", "{token}", None),
    (f"{_USAGE}output_tokens", "counter", "{token}", None),
    (f"{_USAGE}cache_read.input_tokens", "counter", "{token}", None),
    (f"{_USAGE}cache_write.input_tokens", "counter", "{token}", None),
    (f"{_USAGE}reasoning.output_tokens", "counter", "{token}", None),
    ("gen_ai.invoke_agent.duration", "histogram", "s", AGENT_SECONDS),
    ("gen_ai.invoke_agent.inference_calls", "histogram", "{inference_call}", [*CALLS]),
    ("gen_ai.invoke_agent.tool_calls", "histogram", "{tool_call}", [*CALLS]),
    ("gen_ai.execute_tool.duration", "histogram", "s", SECONDS),
]
"""The 14 instruments of ADR 0017 section 8 in `v0.1.0`: name, kind, unit, buckets."""
