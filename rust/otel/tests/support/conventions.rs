// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! The vendored conventions fixture of FR-OT1 (ADR 0010, section 5): the span names, kinds and
//! required and conditionally required attributes of the three spans lugos records, copied from
//! `open-telemetry/semantic-conventions-genai` at the tag `v0.1.0` (2026-11-21), with the file and
//! line of each row. Each conditionally required attribute is marked: `Set` (lugos sets it on
//! every such span of a run that has the value), `OnError` (set only when the operation ended in
//! an error) or `Omitted`, with the reason. Also the usage-detail attributes of FR-RES28.

use lugos_otel::SpanKind;

/// The conventions' repository tag.
pub const TAG: &str = "v0.1.0";

/// What lugos does with one attribute of the conventions.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Mark {
    Set,
    OnError,
    Omitted(&'static str),
}

/// One span type of the conventions: its file, name pattern, kind and attribute rows
/// (`name`, line, mark).
pub struct ConventionSpan {
    pub file: &'static str,
    pub pattern: &'static str,
    pub kind: SpanKind,
    pub attributes: &'static [(&'static str, u32, Mark)],
}

const NOT_IN_LUGOS: Mark = Mark::Omitted("not in lugos's model request or events");
const DEFERRED: Mark =
    Mark::Omitted("deferred: lugos does not tell text from JSON output in events");

/// `gen_ai.invoke_agent.internal`: name at line 213, kind at 219.
pub const INVOKE_AGENT: ConventionSpan = ConventionSpan {
    file: "docs/gen-ai/gen-ai-agent-spans.md",
    pattern: "{gen_ai.operation.name} {gen_ai.agent.name}",
    kind: SpanKind::Internal,
    attributes: &[
        ("gen_ai.operation.name", 233, Mark::Set),
        ("error.type", 234, Mark::OnError),
        ("gen_ai.agent.description", 235, Mark::Omitted("lugos agents have no description")),
        ("gen_ai.agent.name", 236, Mark::Set),
        ("gen_ai.conversation.id", 237, Mark::Set),
        ("gen_ai.data_source.id", 238, NOT_IN_LUGOS),
        ("gen_ai.output.type", 239, DEFERRED),
        ("gen_ai.request.choice.count", 240, NOT_IN_LUGOS),
        ("gen_ai.request.seed", 241, NOT_IN_LUGOS),
    ],
};

/// `gen_ai.client.inference`: name at line 65, kind at 53.
pub const CHAT: ConventionSpan = ConventionSpan {
    file: "docs/gen-ai/client-inference.md",
    pattern: "{gen_ai.operation.name} {gen_ai.request.model}",
    kind: SpanKind::Client,
    attributes: &[
        ("gen_ai.operation.name", 77, Mark::Set),
        ("gen_ai.provider.name", 78, Mark::Set),
        ("error.type", 79, Mark::OnError),
        ("gen_ai.conversation.id", 80, Mark::Set),
        ("gen_ai.output.type", 81, DEFERRED),
        ("gen_ai.prompt.name", 82, Mark::Set),
        ("gen_ai.prompt.version", 83, Mark::Set),
        ("gen_ai.request.choice.count", 84, NOT_IN_LUGOS),
        ("gen_ai.request.model", 85, Mark::Set),
        ("gen_ai.request.seed", 86, NOT_IN_LUGOS),
        ("gen_ai.request.stream", 87, Mark::Set),
        ("gen_ai.request.top_k", 88, NOT_IN_LUGOS),
        (
            "server.port",
            89,
            Mark::Omitted(
                "required only with server.address; the model port's endpoint is not in events",
            ),
        ),
    ],
};

/// `gen_ai.execute_tool`: name at line 58, kind at 60.
pub const EXECUTE_TOOL: ConventionSpan = ConventionSpan {
    file: "docs/gen-ai/execute-tool.md",
    pattern: "execute_tool {gen_ai.tool.name}",
    kind: SpanKind::Internal,
    attributes: &[
        ("gen_ai.operation.name", 74, Mark::Set),
        ("gen_ai.tool.name", 75, Mark::Set),
        ("error.type", 76, Mark::OnError),
        ("gen_ai.agent.name", 77, Mark::Set),
        ("gen_ai.conversation.id", 78, Mark::Set),
        ("gen_ai.tool.call.id", 79, Mark::Set),
    ],
};

/// The content attributes the option governs (`gen-ai-spans.md`, "Content capture").
pub const CONTENT_KEYS: [&str; 5] = [
    "gen_ai.input.messages",
    "gen_ai.output.messages",
    "gen_ai.system_instructions",
    "gen_ai.tool.call.arguments",
    "gen_ai.tool.call.result",
];

/// The recommended usage-detail attributes of the inference span (`client-inference.md`, lines
/// 106, 107 and 113), each "when available and non-zero".
pub const USAGE_DETAILS: [(&str, u32); 3] = [
    ("gen_ai.usage.cache_read.input_tokens", 106),
    ("gen_ai.usage.cache_write.input_tokens", 107),
    ("gen_ai.usage.reasoning.output_tokens", 113),
];
