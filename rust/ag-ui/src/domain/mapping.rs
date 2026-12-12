// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! The AG-UI mapping (ADR 0006, section 3): a synchronous fold over a run's events. Each event is
//! mapped when it arrives and nothing waits for the next one. No timestamps, no ids of its own:
//! the same events always give the same AG-UI events.

use super::events::{AguiEvent, AguiInterrupt, RunFinishedOutcome, TokenUsage};
use lugos_core::{
    AgentEvent, ApprovalRequest, Decision, HookName, JsonSchema, RunResult, StopReason, json_text,
};
use serde_json::{Map, Value, json};
use std::collections::BTreeMap;

/// The protocol version lugos speaks.
const PROTOCOL_VERSION: &str = "1.0";

/// The expiry the application recorded for each request, by request id; a request it left out
/// has none.
pub type RecordedInterrupts = BTreeMap<String, String>;

/// What the fold remembers between events.
pub(crate) struct Mapping {
    thread_id: String,
    run_id: String,
    /// The open step and the open text message, if any.
    step: Option<u64>,
    message: Option<String>,
    /// The text message of the current reply: a discarded reply's, or a tool call's parent.
    reply: Option<String>,
    usage: Vec<AgentEvent>,
    requests: Vec<ApprovalRequest>,
    /// Set once a terminal event was mapped: nothing follows it.
    pub(crate) ended: bool,
}

/// `metadata` holding `value` under lugos's own key.
fn metadata(value: Value) -> Option<Map<String, Value>> {
    Some(Map::from_iter([("lugos".to_owned(), value)]))
}

impl Mapping {
    pub(crate) fn new(thread_id: &str, run_id: &str) -> Self {
        Self {
            thread_id: thread_id.to_owned(),
            run_id: run_id.to_owned(),
            step: None,
            message: None,
            reply: None,
            usage: Vec::new(),
            requests: Vec::new(),
            ended: false,
        }
    }

    /// Maps one event. `recorded` gives the expiry of each request when an interrupted run
    /// finishes. Any event but a text delta closes the open message, a new step and a terminal
    /// event the open step too.
    pub(crate) fn map(
        &mut self,
        event: &AgentEvent,
        recorded: &RecordedInterrupts,
    ) -> Vec<AguiEvent> {
        let mut out = Vec::new();
        if self.ended {
            return out;
        }
        if let AgentEvent::TextDelta { message_id, delta } = event {
            if self.message.as_ref() != Some(message_id) {
                self.close_message(&mut out);
                self.message = Some(message_id.clone());
                self.reply.clone_from(&self.message);
                let role = Some("assistant".to_owned());
                out.push(AguiEvent::TextMessageStart { message_id: message_id.clone(), role });
            }
            let (message_id, delta) = (message_id.clone(), delta.clone());
            out.push(AguiEvent::TextMessageContent { message_id, delta });
            return out;
        }
        self.close_message(&mut out);
        match event {
            AgentEvent::RunStarted { run_id, .. } => out.push(self.started(Some(run_id))),
            AgentEvent::StepStarted { step } => {
                self.close_step(&mut out);
                (self.step, self.reply) = (Some(*step), None);
                out.push(AguiEvent::StepStarted { step_name: format!("step-{step}") });
            }
            AgentEvent::Usage { usage } => {
                self.usage.push(event.clone());
                let (name, value) = ("lugos.usage".to_owned(), json!({ "usage": usage }));
                out.push(AguiEvent::Custom { name, value });
            }
            // A reply that `after_model` guides or denies is discarded: its text was streamed.
            AgentEvent::Decision {
                hook: HookName::AfterModel,
                decision: Decision::Guide { .. } | Decision::Deny { .. },
            } => out.extend(self.reply.take().map(|message_id| AguiEvent::Custom {
                name: "lugos.discarded".to_owned(),
                value: json!({ "messageId": message_id }),
            })),
            AgentEvent::ToolCall { call } => out.extend([
                AguiEvent::ToolCallStart {
                    tool_call_id: call.call_id.clone(),
                    tool_call_name: call.name.clone(),
                    parent_message_id: self.reply.clone(),
                },
                AguiEvent::ToolCallArgs {
                    tool_call_id: call.call_id.clone(),
                    delta: call.input.clone(),
                },
                AguiEvent::ToolCallEnd { tool_call_id: call.call_id.clone() },
            ]),
            AgentEvent::ToolResult { result } => out.push(AguiEvent::ToolCallResult {
                message_id: format!("{}-result", result.call_id),
                tool_call_id: result.call_id.clone(),
                content: json_text(&result.output),
                role: Some("tool".to_owned()),
            }),
            AgentEvent::Interrupt { request, .. } => self.requests.push(request.clone()),
            AgentEvent::RunFinished { stop_reason, output } => {
                self.close_step(&mut out);
                // AG-UI forbids a `null` result: an output that is `null` is left out.
                let result = output.clone().filter(|output| !output.is_null());
                out.push(self.finished(*stop_reason, result, recorded));
            }
            AgentEvent::RunError { error } => {
                self.close_step(&mut out);
                self.ended = true;
                let code = error.code.clone();
                // A fixed message: never the error's own, which may carry internals.
                let message = match &code {
                    Some(code) => format!("The run failed ({code})."),
                    None => "The run failed.".to_owned(),
                };
                out.push(AguiEvent::RunError { message, code, usage: self.usage() });
            }
            _ => {}
        }
        out
    }

    fn close_message(&mut self, out: &mut Vec<AguiEvent>) {
        out.extend(self.message.take().map(|message_id| AguiEvent::TextMessageEnd { message_id }));
    }

    fn close_step(&mut self, out: &mut Vec<AguiEvent>) {
        let step = self.step.take();
        out.extend(step.map(|step| AguiEvent::StepFinished { step_name: format!("step-{step}") }));
    }

    /// `RUN_STARTED` with the client's ids; the lugos run id, when known, only in its metadata.
    fn started(&self, core_run_id: Option<&String>) -> AguiEvent {
        AguiEvent::RunStarted {
            thread_id: self.thread_id.clone(),
            run_id: self.run_id.clone(),
            protocol_version: Some(PROTOCOL_VERSION.to_owned()),
            metadata: core_run_id.and_then(|run_id| metadata(json!({ "runId": run_id }))),
        }
    }

    fn finished(
        &mut self,
        stop_reason: StopReason,
        result: Option<Value>,
        recorded: &RecordedInterrupts,
    ) -> AguiEvent {
        self.ended = true;
        let outcome = match stop_reason {
            StopReason::End => RunFinishedOutcome::Success,
            StopReason::Interrupted => RunFinishedOutcome::Interrupt {
                interrupts: self.requests.iter().map(|each| interrupt(each, recorded)).collect(),
            },
            _ => RunFinishedOutcome::Cancelled,
        };
        AguiEvent::RunFinished {
            thread_id: self.thread_id.clone(),
            run_id: self.run_id.clone(),
            outcome: Some(outcome),
            result,
            usage: self.usage(),
            metadata: metadata(json!({ "stopReason": stop_reason })),
        }
    }

    /// The run's summed usage, only when no term is estimated: AG-UI forbids an unknown count.
    fn usage(&self) -> Option<Vec<TokenUsage>> {
        let usage = RunResult::from_events(&self.usage).usage;
        let (input_tokens, output_tokens) = (usage.input_tokens, usage.output_tokens);
        (!usage.estimated).then(|| vec![TokenUsage { input_tokens, output_tokens }])
    }
}

/// What an elicitation's answer must be, the resume payload: MCP's `ElicitResult` (ADR 0007,
/// section 4), accepted with content that `form` describes, or declined or cancelled.
fn response_schema(form: &JsonSchema) -> Map<String, Value> {
    let branches = json!([
        {
            "type": "object",
            "properties": { "action": { "const": "accept" }, "content": form },
            "required": ["action", "content"],
            "additionalProperties": false,
        },
        {
            "type": "object",
            "properties": { "action": { "enum": ["decline", "cancel"] } },
            "required": ["action"],
            "additionalProperties": false,
        },
    ]);
    Map::from_iter([("oneOf".to_owned(), branches)])
}

fn interrupt(request: &ApprovalRequest, recorded: &RecordedInterrupts) -> AguiInterrupt {
    let (asked, unknown) = (request.elicitation.as_ref(), request.outcome_unknown.as_ref());
    let reason = match (asked, unknown, &request.call) {
        (Some(_), ..) => "elicitation",
        (_, Some(_), _) => "outcome_unknown",
        (.., Some(_)) => "tool_approval",
        _ => "approval",
    };
    let mut lugos = Map::new();
    lugos.extend(request.effect.map(|effect| ("effect".to_owned(), json!(effect))));
    lugos.extend(asked.map(|ask| ("requestedSchema".to_owned(), json!(ask.requested_schema))));
    lugos.extend(unknown.map(|unknown| ("idempotencyKey".to_owned(), json!(unknown.key))));
    AguiInterrupt {
        id: request.request_id.clone(),
        reason: reason.to_owned(),
        message: Some(asked.map_or(&request.reason, |ask| &ask.message).clone()),
        tool_call_id: request.call.as_ref().map(|call| call.call_id.clone()),
        response_schema: asked.map(|ask| response_schema(&ask.requested_schema)),
        expires_at: recorded.get(&request.request_id).cloned(),
        metadata: if lugos.is_empty() { None } else { metadata(Value::Object(lugos)) },
    }
}

/// Maps a run's events to AG-UI events, with the client's `thread_id` and `run_id`. The lugos run
/// id travels only in `RUN_STARTED`'s `metadata.lugos.runId`; `interrupts` gives the expiry
/// recorded for each request of an interrupted run. Run state, decision reasons and feedback,
/// instructions and error messages are never part of the result.
pub fn agui_events<'a>(
    events: impl IntoIterator<Item = &'a AgentEvent>,
    thread_id: &str,
    run_id: &str,
    interrupts: &RecordedInterrupts,
) -> Vec<AguiEvent> {
    let mut mapping = Mapping::new(thread_id, run_id);
    events.into_iter().flat_map(|event| mapping.map(event, interrupts)).collect()
}

/// A run that does not run: `RUN_STARTED`, then an interrupt outcome listing the requests still
/// pending, as AG-UI allows when a resume does not answer them all.
pub(crate) fn pending_events(
    thread_id: &str,
    run_id: &str,
    pending: impl IntoIterator<Item = (ApprovalRequest, Option<String>)>,
    core_run_id: Option<&String>,
) -> [AguiEvent; 2] {
    let (mut mapping, mut recorded) = (Mapping::new(thread_id, run_id), BTreeMap::new());
    for (request, expires_at) in pending {
        recorded.extend(expires_at.map(|at| (request.request_id.clone(), at)));
        mapping.requests.push(request);
    }
    let started = mapping.started(core_run_id);
    [started, mapping.finished(StopReason::Interrupted, None, &recorded)]
}
