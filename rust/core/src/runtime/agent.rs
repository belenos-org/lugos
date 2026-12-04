// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Agents and the run of one step.
//!
//! This is the tracer (M15 T12b): a run of one step whose model streams text and reports its
//! usage. Tools, further steps, hooks, interrupts and the pure state machine come with the tasks
//! that port them (T13b, T15a, T15b).

use super::ids::RandomIds;
use super::run_handle::RunHandle;
use crate::domain::events::{AgentEvent, StopReason};
use crate::domain::messages::{Message, UserPart};
use crate::domain::model_call::{ModelRequest, ModelStreamPart};
use crate::domain::usage::{ReportedUsage, Usage};
use crate::ports::ids::IdGen;
use crate::ports::model::ModelPort;
use futures::stream::{self, BoxStream, StreamExt};
use serde_json::Value;
use std::sync::Arc;

/// The options of [`define_agent`]: start from `AgentOptions::default()` and assign fields.
#[derive(Clone, Default)]
#[non_exhaustive]
pub struct AgentOptions {
    /// The agent's name, written into `run.started`.
    pub name: String,
    /// The agent's instructions, sent as the system message.
    pub instructions: Option<String>,
    /// The id generator; random version-4 UUIDs when `None`.
    pub ids: Option<Arc<dyn IdGen>>,
}

/// An immutable agent definition, made by [`define_agent`]. It holds no run state.
#[derive(Clone)]
pub struct Agent {
    name: String,
    instructions: Option<String>,
    model: Arc<dyn ModelPort>,
    ids: Arc<dyn IdGen>,
}

impl Agent {
    /// Starts a run on `input`; nothing happens until its handle is polled.
    pub fn run(&self, input: impl Into<String>) -> RunHandle {
        let run = Run {
            agent: self.clone(),
            input: input.into(),
            phase: Phase::Start,
        };
        RunHandle::new(
            stream::unfold(run, |mut run| async move {
                let event = run.advance().await?;
                Some((event, run))
            })
            .boxed(),
        )
    }
}

/// Returns an agent. It performs no I/O and starts nothing.
pub fn define_agent(model: Arc<dyn ModelPort>, options: AgentOptions) -> Agent {
    Agent {
        name: options.name,
        instructions: options.instructions,
        model,
        ids: options
            .ids
            .unwrap_or_else(|| Arc::new(RandomIds::default())),
    }
}

/// Where a run is: each phase yields the next event.
enum Phase {
    Start,
    Step,
    Streaming {
        parts: BoxStream<'static, ModelStreamPart>,
        message_id: String,
        reply: String,
        reported: ReportedUsage,
    },
    Finish {
        reply: String,
    },
    Done,
}

struct Run {
    agent: Agent,
    input: String,
    phase: Phase,
}

impl Run {
    /// The run's next event, or `None` once it has finished.
    async fn advance(&mut self) -> Option<AgentEvent> {
        loop {
            match std::mem::replace(&mut self.phase, Phase::Done) {
                Phase::Start => {
                    self.phase = Phase::Step;
                    return Some(AgentEvent::RunStarted {
                        run_id: self.agent.ids.next_id(),
                        agent: self.agent.name.clone(),
                        model: Some(self.agent.model.id().to_owned()),
                    });
                }
                Phase::Step => {
                    let mut messages = Vec::new();
                    if let Some(instructions) = &self.agent.instructions {
                        messages.push(Message::System {
                            content: instructions.clone(),
                        });
                    }
                    let text = std::mem::take(&mut self.input);
                    messages.push(Message::User {
                        content: vec![UserPart::Text { text }],
                    });
                    self.phase = Phase::Streaming {
                        parts: self.agent.model.stream(ModelRequest {
                            messages,
                            ..ModelRequest::default()
                        }),
                        message_id: self.agent.ids.next_id(),
                        reply: String::new(),
                        reported: ReportedUsage::default(),
                    };
                    return Some(AgentEvent::StepStarted { step: 1 });
                }
                Phase::Streaming {
                    mut parts,
                    message_id,
                    mut reply,
                    mut reported,
                } => match parts.next().await {
                    Some(ModelStreamPart::TextDelta { delta }) => {
                        reply.push_str(&delta);
                        let event = AgentEvent::TextDelta {
                            message_id: message_id.clone(),
                            delta,
                        };
                        self.phase = Phase::Streaming {
                            parts,
                            message_id,
                            reply,
                            reported,
                        };
                        return Some(event);
                    }
                    Some(ModelStreamPart::Finish { usage, .. }) => {
                        reported = usage.unwrap_or_default();
                        self.phase = Phase::Streaming {
                            parts,
                            message_id,
                            reply,
                            reported,
                        };
                    }
                    Some(_) => {
                        self.phase = Phase::Streaming {
                            parts,
                            message_id,
                            reply,
                            reported,
                        };
                    }
                    None => {
                        self.phase = Phase::Finish { reply };
                        return Some(AgentEvent::Usage {
                            usage: charged(reported),
                        });
                    }
                },
                Phase::Finish { reply } => {
                    return Some(AgentEvent::RunFinished {
                        stop_reason: StopReason::End,
                        output: Some(Value::String(reply)),
                    });
                }
                Phase::Done => return None,
            }
        }
    }
}

/// The usage charged for a model call. Until the worst-case estimate is ported (T15a), a count
/// that was not reported is charged as 0 and the usage is marked estimated.
fn charged(reported: ReportedUsage) -> Usage {
    Usage {
        input_tokens: reported.input_tokens.unwrap_or_default(),
        output_tokens: reported.output_tokens.unwrap_or_default(),
        cached_input_tokens: reported.cached_input_tokens,
        cache_write_input_tokens: reported.cache_write_input_tokens,
        reasoning_tokens: reported.reasoning_tokens,
        estimated: reported.input_tokens.is_none() || reported.output_tokens.is_none(),
    }
}
