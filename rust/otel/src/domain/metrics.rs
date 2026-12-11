// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! GenAI metrics as a second fold over a run's events (ADR 0017, section 8): each event and the
//! time it was observed, the same as the spans', give the measurements to record.

use super::spans::{AFTER_REPLY, OTHER_TOOL, code_of, refused_name, split};
use lugos_core::{AgentEvent, ToolResultKind};
use std::collections::BTreeMap;

/// Metric attributes, by name: strings only.
pub type MetricAttributes = BTreeMap<String, String>;

/// One value to record on the instrument `name`.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct Measurement {
    pub(crate) name: String,
    pub(crate) value: f64,
    pub(crate) attributes: MetricAttributes,
}

/// An instrument: its name, its unit, and the bucket advice of a histogram (none for a counter).
pub(crate) type Instrument = (&'static str, &'static str, Option<&'static [f64]>);

// Instrument names, units and bucket advice of semantic-conventions-genai v0.1.0, copied.
const SECONDS: &[f64] =
    &[0.01, 0.02, 0.04, 0.08, 0.16, 0.32, 0.64, 1.28, 2.56, 5.12, 10.24, 20.48, 40.96, 81.92];
const TOKENS: &[f64] = &[
    1.0,
    4.0,
    16.0,
    64.0,
    256.0,
    1024.0,
    4096.0,
    16384.0,
    65536.0,
    262_144.0,
    1_048_576.0,
    4_194_304.0,
    16_777_216.0,
    67_108_864.0,
];
const AGENT_SECONDS: &[f64] = &[
    0.1, 0.2, 0.4, 0.8, 1.6, 3.2, 6.4, 12.8, 25.6, 51.2, 102.4, 204.8, 409.6, 900.0, 1800.0,
    3600.0, 7200.0, 14400.0, 43200.0, 86400.0,
];
const CALLS: &[f64] = &[1.0, 2.0, 4.0, 8.0, 16.0, 32.0, 64.0, 128.0];
const DURATION: &str = "gen_ai.client.inference.duration";
const TOKEN: &str = "{token}";

/// The 14 instruments lugos records.
pub(crate) const INSTRUMENTS: &[Instrument] = &[
    (DURATION, "s", Some(SECONDS)),
    ("gen_ai.client.inference.time_to_first_chunk", "s", Some(SECONDS)),
    ("gen_ai.client.inference.time_per_output_chunk", "s", Some(SECONDS)),
    ("gen_ai.client.inference.operation.input_tokens", TOKEN, Some(TOKENS)),
    ("gen_ai.client.inference.operation.output_tokens", TOKEN, Some(TOKENS)),
    ("gen_ai.client.inference.usage.input_tokens", TOKEN, None),
    ("gen_ai.client.inference.usage.output_tokens", TOKEN, None),
    ("gen_ai.client.inference.usage.cache_read.input_tokens", TOKEN, None),
    ("gen_ai.client.inference.usage.cache_write.input_tokens", TOKEN, None),
    ("gen_ai.client.inference.usage.reasoning.output_tokens", TOKEN, None),
    ("gen_ai.invoke_agent.duration", "s", Some(AGENT_SECONDS)),
    ("gen_ai.invoke_agent.inference_calls", "{inference_call}", Some(CALLS)),
    ("gen_ai.invoke_agent.tool_calls", "{tool_call}", Some(CALLS)),
    ("gen_ai.execute_tool.duration", "s", Some(SECONDS)),
];

/// The model call that just ended, held until the next event: its duration in seconds, its
/// measured tokens, and whether its usage was estimated.
#[derive(Debug)]
struct Ended {
    seconds: f64,
    tokens: Vec<Measurement>,
    estimated: bool,
}

/// The fold of one execution. Attribute sets: inference and agent, of the values of the `chat` and
/// agent spans, and tool; never a run id, a conversation id or a caller attribute.
#[derive(Debug, Default)]
pub(crate) struct MetricFold {
    agent: MetricAttributes,
    inference: MetricAttributes,
    started: u64,
    steps: u64,
    tools: u64,
    /// The open model call: when it started and when its last delta arrived.
    chat: Option<(u64, Option<u64>)>,
    /// A `run.error` right after it is the model call's own failure, recorded as `error.type` on
    /// its duration, when the reply was incomplete, or when its usage is estimated (the core
    /// charges a model call that failed before its `finish` with an estimate) and the error is not
    /// one the run raises after a complete reply. Exact tokens are recorded whatever follows.
    ended: Option<Ended>,
    /// When each tool call of this execution started, by call id.
    calls: BTreeMap<String, u64>,
}

fn set(pairs: &[(&str, &str)]) -> MetricAttributes {
    pairs.iter().map(|(key, value)| ((*key).to_owned(), (*value).to_owned())).collect()
}

fn measure(name: &str, value: f64, attributes: MetricAttributes) -> Measurement {
    Measurement { name: name.to_owned(), value, attributes }
}

fn with(mut base: MetricAttributes, extra: &MetricAttributes) -> MetricAttributes {
    base.extend(extra.clone());
    base
}

impl MetricFold {
    /// Folds `event`, observed at `now` in ms, into the measurements to record.
    pub(crate) fn fold(&mut self, event: &AgentEvent, now: u64) -> Vec<Measurement> {
        // A clock that steps back gives 0, never a negative or wrapped duration.
        let since = |at: u64| now.saturating_sub(at) as f64 / 1000.0;
        let error = match event {
            AgentEvent::RunError { error } => {
                Some(error.code.clone().unwrap_or(error.name.clone()))
            }
            _ => None,
        };
        let failure = error
            .as_ref()
            .map_or_else(MetricAttributes::new, |error| set(&[("error.type", error)]));
        let mut measurements = Vec::new();
        if let Some(ended) = self.ended.take() {
            let code = error.as_deref().unwrap_or("");
            let failed =
                code == "model_incomplete" || (ended.estimated && !AFTER_REPLY.contains(&code));
            let attributes = if failed {
                with(self.inference.clone(), &failure)
            } else {
                self.inference.clone()
            };
            measurements.push(measure(DURATION, ended.seconds, attributes));
            measurements.extend(ended.tokens);
        }
        match event {
            AgentEvent::RunStarted { agent, model, .. } => {
                let model = model.as_deref().map(split);
                self.agent =
                    set(&[("gen_ai.operation.name", "invoke_agent"), ("gen_ai.agent.name", agent)]);
                self.inference = set(&[("gen_ai.operation.name", "chat")]);
                if let Some((provider, name)) = &model {
                    self.agent.extend(set(&[("gen_ai.request.model", name)]));
                    self.inference.extend(set(&[
                        ("gen_ai.provider.name", provider),
                        ("gen_ai.request.model", name),
                    ]));
                }
                self.started = now;
            }
            AgentEvent::StepStarted { .. } => {
                self.steps += 1;
                self.chat = Some((now, None));
            }
            AgentEvent::TextDelta { .. } | AgentEvent::ObjectDelta { .. } => {
                if let Some((at, last)) = &mut self.chat {
                    measurements.push(match last {
                        None => measure(
                            "gen_ai.client.inference.time_to_first_chunk",
                            since(*at),
                            self.inference.clone(),
                        ),
                        Some(last) => measure(
                            "gen_ai.client.inference.time_per_output_chunk",
                            since(*last),
                            self.inference.clone(),
                        ),
                    });
                    *last = Some(now);
                }
            }
            AgentEvent::Usage { usage } => {
                // Usage reported by a tool is not an inference; an estimate is not a provider's count.
                let Some((at, _)) = self.chat.take() else { return measurements };
                let counters = [
                    ("input_tokens", Some(usage.input_tokens)),
                    ("output_tokens", Some(usage.output_tokens)),
                    ("cache_read.input_tokens", usage.cached_input_tokens),
                    ("cache_write.input_tokens", usage.cache_write_input_tokens),
                    ("reasoning.output_tokens", usage.reasoning_tokens),
                ];
                let mut tokens = vec![
                    measure(
                        "gen_ai.client.inference.operation.input_tokens",
                        usage.input_tokens as f64,
                        self.inference.clone(),
                    ),
                    measure(
                        "gen_ai.client.inference.operation.output_tokens",
                        usage.output_tokens as f64,
                        self.inference.clone(),
                    ),
                ];
                for (name, count) in counters {
                    // All but reasoning take the `unknown` modality.
                    let modality = if name.starts_with("reasoning") {
                        set(&[])
                    } else {
                        set(&[("gen_ai.token.modality", "unknown")])
                    };
                    if let Some(count) = count.filter(|count| *count > 0) {
                        let name = format!("gen_ai.client.inference.usage.{name}");
                        tokens.push(measure(
                            &name,
                            count as f64,
                            with(self.inference.clone(), &modality),
                        ));
                    }
                }
                let estimated = usage.estimated;
                self.ended = Some(Ended {
                    seconds: since(at),
                    tokens: if estimated { Vec::new() } else { tokens },
                    estimated,
                });
            }
            AgentEvent::ToolCall { call } => {
                self.calls.insert(call.call_id.clone(), now);
            }
            AgentEvent::ToolResult { result } => {
                // A denied call was not executed; a resumed call has no `tool.call` in this execution.
                if result.kind == ToolResultKind::Denied {
                    return measurements;
                }
                self.tools += 1;
                let agent = self.agent.get("gen_ai.agent.name").cloned().unwrap_or_default();
                // A name the model made up is model output: `_OTHER` keeps the series bounded.
                let name = if refused_name(result.kind, &result.output) {
                    OTHER_TOOL
                } else {
                    &result.name
                };
                let mut attributes =
                    set(&[("gen_ai.tool.name", name), ("gen_ai.agent.name", &agent)]);
                if result.kind == ToolResultKind::Error {
                    attributes.extend(set(&[("error.type", &code_of(&result.output))]));
                }
                if let Some(at) = self.calls.get(&result.call_id) {
                    measurements.push(measure(
                        "gen_ai.execute_tool.duration",
                        since(*at),
                        attributes,
                    ));
                }
            }
            AgentEvent::RunFinished { .. } | AgentEvent::RunError { .. } => {
                // A model call still open ends with the run, as its span does.
                if let Some((at, _)) = self.chat.take() {
                    measurements.push(measure(
                        DURATION,
                        since(at),
                        with(self.inference.clone(), &failure),
                    ));
                }
                measurements.extend([
                    measure(
                        "gen_ai.invoke_agent.duration",
                        since(self.started),
                        with(self.agent.clone(), &failure),
                    ),
                    measure(
                        "gen_ai.invoke_agent.inference_calls",
                        self.steps as f64,
                        self.agent.clone(),
                    ),
                    measure(
                        "gen_ai.invoke_agent.tool_calls",
                        self.tools as f64,
                        self.agent.clone(),
                    ),
                ]);
            }
            _ => {}
        }
        measurements
    }
}
