// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! The audit entry (ADR 0017, section 6): one JSON-safe shape for the audited agent, the audited
//! desk and the audited stores, with when, who, what and the ids that correlate them; and the
//! pure fold of a run's events and of a resume into entries.

use lugos_core::{
    AgentEvent, ApprovalAnswer, ApprovalRecord, ApprovalRequest, Approvals, Decision, Effect,
    HookName, SerializedRunState,
};
use serde::ser::SerializeMap;
use serde::{Deserialize, Serialize, Serializer};

/// One audit entry: strings, numbers and booleans only, absent fields omitted. Its JSON form
/// writes the fields in the reference's order. Start from `AuditEntry::default()` and assign
/// fields.
#[derive(Debug, Clone, PartialEq, Eq, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
#[non_exhaustive]
pub struct AuditEntry {
    /// The entry's `type`: `run.started`, `approval.applied`, `hook.decision`,
    /// `approval.raised`, `run.ended`, `approval.requested`, `approval.answered`, `run.claimed`,
    /// `resume.refused`, `run.released`, `store.deleted` or `store.pruned`.
    #[serde(rename = "type")]
    pub kind: String,
    /// The wrapper's clock, in milliseconds.
    pub at: u64,
    /// Who: the wrapper's actor, the answering actor or the asker.
    pub actor: Option<String>,
    /// The tenant.
    pub tenant: Option<String>,
    /// The agent's name.
    pub agent: Option<String>,
    /// The run's id.
    pub run_id: Option<String>,
    /// The approval request's id.
    pub request_id: Option<String>,
    /// The tool call's id.
    pub call_id: Option<String>,
    /// The tool's name.
    pub tool_name: Option<String>,
    /// The tool's effect.
    pub effect: Option<Effect>,
    /// The hook of a `hook.decision`.
    pub hook: Option<HookName>,
    /// The store of a store entry: `run`, `approval` or `conversation`.
    pub store: Option<String>,
    /// The record a store entry is about.
    pub id: Option<String>,
    /// What happened: an answer status, a refusal, a decision kind, a stop reason, `error`, `ok`.
    pub outcome: Option<String>,
    /// A reason code: an error code, a not-ready reason, `decline` or `cancel`,
    /// `outcome_unknown`.
    pub code: Option<String>,
    /// Whether a `run.started` is a resume.
    pub resumed: Option<bool>,
    /// The number of records a prune deleted.
    pub count: Option<u64>,
    /// A prune's cut.
    pub before: Option<u64>,
    /// Free text, only with `AuditContent::Entry`.
    pub reason: Option<String>,
    /// Whether the wrapper's actor came first, as the reference's spread writes it.
    #[serde(skip)]
    pub(crate) actor_first: bool,
}

impl Serialize for AuditEntry {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let mut map = serializer.serialize_map(None)?;
        map.serialize_entry("at", &self.at)?;
        if self.actor_first {
            map.serialize_entry("actor", &self.actor)?;
        }
        if let Some(tenant) = &self.tenant {
            map.serialize_entry("tenant", tenant)?;
        }
        map.serialize_entry("type", &self.kind)?;
        let early = [("runId", &self.run_id), ("agent", &self.agent)];
        for (key, value) in early {
            if let Some(value) = value {
                map.serialize_entry(key, value)?;
            }
        }
        if let Some(resumed) = self.resumed {
            map.serialize_entry("resumed", &resumed)?;
        }
        if let Some(hook) = self.hook {
            map.serialize_entry("hook", &hook)?;
        }
        let ids = [
            ("store", &self.store),
            ("id", &self.id),
            ("requestId", &self.request_id),
            ("callId", &self.call_id),
            ("toolName", &self.tool_name),
        ];
        for (key, value) in ids {
            if let Some(value) = value {
                map.serialize_entry(key, value)?;
            }
        }
        if let Some(effect) = self.effect {
            map.serialize_entry("effect", &effect)?;
        }
        if let Some(actor) = self.actor.as_ref().filter(|_| !self.actor_first) {
            map.serialize_entry("actor", actor)?;
        }
        for (key, value) in [("outcome", &self.outcome), ("code", &self.code)] {
            if let Some(value) = value {
                map.serialize_entry(key, value)?;
            }
        }
        for (key, value) in [("count", self.count), ("before", self.before)] {
            if let Some(value) = value {
                map.serialize_entry(key, &value)?;
            }
        }
        if let Some(reason) = &self.reason {
            map.serialize_entry("reason", reason)?;
        }
        map.end()
    }
}

/// An entry of `kind`, every other field absent.
pub(crate) fn entry(kind: &str) -> AuditEntry {
    AuditEntry { kind: kind.to_owned(), ..AuditEntry::default() }
}

/// The reference's string of a value serde writes as a string, or as an object tagged `kind`.
pub(crate) fn name_of<T: Serialize>(value: &T) -> Option<String> {
    let value = serde_json::to_value(value).ok()?;
    let name = value.get("kind").unwrap_or(&value);
    name.as_str().map(str::to_owned)
}

/// A free-text reason, kept only when the caller asked for content in entries.
pub(crate) fn reason_of(content: bool, text: Option<&str>) -> Option<String> {
    text.filter(|_| content).map(str::to_owned)
}

/// Sets the ids and the effect of an approval request.
fn request_ids(entry: &mut AuditEntry, request: &ApprovalRequest) {
    entry.request_id = Some(request.request_id.clone());
    if let Some(call) = &request.call {
        entry.call_id = Some(call.call_id.clone());
        entry.tool_name = Some(call.name.clone());
    }
    entry.effect = request.effect;
}

/// Sets the ids and the effect of an approval record.
pub(crate) fn record_ids(entry: &mut AuditEntry, record: &ApprovalRecord) {
    entry.run_id = Some(record.run_id.clone());
    entry.request_id = Some(record.request_id.clone());
    entry.call_id.clone_from(&record.call_id);
    entry.tool_name.clone_from(&record.tool_name);
    entry.effect = record.effect;
}

/// The run an entry is about: its id and its agent's name.
#[derive(Debug, Clone, Default)]
pub(crate) struct RunIds {
    pub(crate) run_id: String,
    pub(crate) agent: String,
}

fn run_entry(kind: &str, run: &RunIds) -> AuditEntry {
    AuditEntry { run_id: Some(run.run_id.clone()), agent: Some(run.agent.clone()), ..entry(kind) }
}

/// The entry an event of `run` gives, or none. A resumed run's `run.started` gives none: its
/// entries were written before its first pull ([`resume_entries`]).
pub(crate) fn event_entry(
    event: &AgentEvent,
    run: &RunIds,
    content: bool,
    resumed: bool,
) -> Option<AuditEntry> {
    match event {
        AgentEvent::RunStarted { .. } if !resumed => {
            Some(AuditEntry { resumed: Some(false), ..run_entry("run.started", run) })
        }
        AgentEvent::Decision { hook, decision } => {
            let text = match decision {
                Decision::Guide { feedback } => feedback,
                Decision::Deny { reason } | Decision::Interrupt { reason } => reason,
                _ => return None,
            };
            Some(AuditEntry {
                hook: Some(*hook),
                outcome: name_of(decision),
                reason: reason_of(content, Some(text)),
                ..run_entry("hook.decision", run)
            })
        }
        AgentEvent::Interrupt { request, .. } => {
            let mut raised = run_entry("approval.raised", run);
            request_ids(&mut raised, request);
            raised.code = request.outcome_unknown.as_ref().map(|_| "outcome_unknown".to_owned());
            raised.reason = reason_of(content, Some(&request.reason));
            Some(raised)
        }
        AgentEvent::RunFinished { stop_reason, .. } => {
            Some(AuditEntry { outcome: name_of(stop_reason), ..run_entry("run.ended", run) })
        }
        AgentEvent::RunError { error } => Some(AuditEntry {
            outcome: Some("error".to_owned()),
            code: error.code.clone(),
            ..run_entry("run.ended", run)
        }),
        _ => None,
    }
}

/// The entries of a resume: its start, then each request of `state` with the answer applied.
pub(crate) fn resume_entries(
    state: &SerializedRunState,
    approvals: &Approvals,
    content: bool,
) -> Vec<AuditEntry> {
    let run = RunIds { run_id: state.run_id.clone(), agent: state.agent.clone() };
    let started = AuditEntry { resumed: Some(true), ..run_entry("run.started", &run) };
    let applied = state.approvals.iter().filter_map(|request| {
        let given = approvals.get(&request.request_id)?;
        let mut applied = run_entry("approval.applied", &run);
        request_ids(&mut applied, request);
        let outcome = match given {
            ApprovalAnswer::Approved { input: Some(_), .. } => "edited",
            ApprovalAnswer::Approved { .. } => "approved",
            ApprovalAnswer::Denied { reason, action } => {
                applied.code = action.as_ref().and_then(name_of);
                applied.reason = reason_of(content, reason.as_deref());
                "denied"
            }
        };
        applied.outcome = Some(outcome.to_owned());
        Some(applied)
    });
    std::iter::once(started).chain(applied).collect()
}
