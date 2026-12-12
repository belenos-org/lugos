// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! The checks of a resume that read no store (ADR 0006, section 5, step 3): which answer each
//! entry gives, whether the entries name one run, whether the actor is an elicitation's asker, and
//! whether an answer contradicts a recorded one. Pure: the router reads the records and writes the
//! answers.

use super::input::{AguiResumeEntry, AguiResumeStatus};
use lugos_core::{
    ApprovalAnswer, ApprovalRecord, ApprovalRequest, ApprovalStatus, DenialAction, Elicitation,
    ElicitationAction, ToolCall,
};
use lugos_hitl::check_elicitation;
use serde_json::{Map, Value};
use std::collections::BTreeSet;

/// The payload's value at `key`, unless it holds a key other than `key` and `optional`.
fn only<'a>(payload: &'a Map<String, Value>, key: &str, optional: &str) -> Option<&'a str> {
    let known = payload.keys().all(|each| each == key || each == optional);
    payload.get(key).filter(|_| known)?.as_str()
}

/// The answer an entry gives to a request. For an elicitation, a `resolved` payload is MCP's
/// `ElicitResult` with no other key: `{ action: 'accept', content }` whose `content` the form
/// accepts, or `{ action: 'decline' | 'cancel' }`; `cancelled` is the action `cancel`. For any
/// other request, a `resolved` payload is `{ answer: 'approved', input? }` or
/// `{ answer: 'denied', reason? }` with no other key, and `cancelled` is denied with the reason
/// `cancelled`. Anything else gives `None`.
fn answer_of(entry: &AguiResumeEntry, asked: Option<&Elicitation>) -> Option<ApprovalAnswer> {
    let cancelled = entry.status == AguiResumeStatus::Cancelled;
    let payload = entry.payload.as_ref().and_then(Value::as_object);
    let denied = |reason, action| Some(ApprovalAnswer::Denied { reason, action });
    if let Some(asked) = asked {
        if cancelled {
            return denied(None, Some(DenialAction::Cancel));
        }
        let payload = payload?;
        if let Some(content) = payload.get("content") {
            let accepted = only(payload, "action", "content") == Some("accept")
                && check_elicitation(&asked.requested_schema, content).is_empty();
            let content = Some(content.clone());
            return accepted.then_some(ApprovalAnswer::Approved { input: None, content });
        }
        return match only(payload, "action", "action")? {
            "decline" => denied(None, Some(DenialAction::Decline)),
            "cancel" => denied(None, Some(DenialAction::Cancel)),
            _ => None,
        };
    }
    if cancelled {
        return denied(Some("cancelled".to_owned()), None);
    }
    let payload = payload?;
    if only(payload, "answer", "input") == Some("approved") {
        return Some(ApprovalAnswer::Approved {
            input: payload.get("input").cloned(),
            content: None,
        });
    }
    if only(payload, "answer", "reason") != Some("denied") {
        return None;
    }
    match payload.get("reason") {
        None => denied(None, None),
        Some(reason) => denied(Some(reason.as_str()?.to_owned()), None),
    }
}

/// Whether `answer` by `actor` differs from the answer recorded on `record`, by the same rule as
/// `lugos-hitl`: the status, the actor, the action, the edited input and the content. Pending and
/// expired records hold no answer.
fn contradicts(record: &ApprovalRecord, answer: &ApprovalAnswer, actor: &str) -> bool {
    if matches!(record.status, ApprovalStatus::Pending | ApprovalStatus::Expired) {
        return false;
    }
    let (status, action, input, content) = match answer {
        ApprovalAnswer::Denied { action, .. } => {
            let action = action.map(|action| match action {
                DenialAction::Decline => ElicitationAction::Decline,
                DenialAction::Cancel => ElicitationAction::Cancel,
            });
            (ApprovalStatus::Denied, action, None, None)
        }
        ApprovalAnswer::Approved { input, content } => {
            let edited = input.is_some();
            let status = if edited { ApprovalStatus::Edited } else { ApprovalStatus::Approved };
            let action = content.as_ref().map(|_| ElicitationAction::Accept);
            (status, action, input.as_ref(), content.as_ref())
        }
    };
    record.status != status
        || record.answered_by.as_deref() != Some(actor)
        || record.action != action
        || record.edited_input.as_ref() != input
        || record.content.as_ref() != content
}

/// One answer to write: the request and what it answers.
pub(crate) struct PlannedAnswer {
    pub(crate) record: ApprovalRecord,
    pub(crate) answer: ApprovalAnswer,
}

/// The run to resume and the answers to write.
pub(crate) struct ResumePlan {
    pub(crate) run_id: String,
    pub(crate) answers: Vec<PlannedAnswer>,
}

/// Checks the entries against the records read for them, in order: an unknown request gives 404; a
/// repeated request, requests of two runs, an invalid payload or an `input` on an unknown-outcome
/// request (a retry under the same idempotency key) give 400; an elicitation answered by anyone but
/// its assignees (its asker) gives 403; an answer that contradicts a recorded one gives 409.
pub(crate) fn plan_resume(
    entries: &[AguiResumeEntry],
    records: Vec<Option<ApprovalRecord>>,
    actor: &str,
) -> Result<ResumePlan, u16> {
    let records = records.into_iter().collect::<Option<Vec<_>>>().ok_or(404_u16)?;
    let ids: BTreeSet<&str> = records.iter().map(|record| record.request_id.as_str()).collect();
    let run_id = records.first().map(|record| record.run_id.clone()).ok_or(400_u16)?;
    if ids.len() != records.len() || records.iter().any(|record| record.run_id != run_id) {
        return Err(400);
    }
    let mut answers = Vec::with_capacity(records.len());
    for (entry, record) in entries.iter().zip(records) {
        let answer = answer_of(entry, record.elicitation.as_ref()).ok_or(400_u16)?;
        let edits = matches!(answer, ApprovalAnswer::Approved { input: Some(_), .. });
        if edits && record.outcome_unknown.is_some() {
            return Err(400);
        }
        answers.push(PlannedAnswer { record, answer });
    }
    let foreign = |PlannedAnswer { record, .. }: &PlannedAnswer| {
        record.elicitation.is_some() && !record.assignees.iter().any(|assignee| assignee == actor)
    };
    if answers.iter().any(foreign) {
        return Err(403);
    }
    if answers.iter().any(|each| contradicts(&each.record, &each.answer, actor)) {
        return Err(409);
    }
    Ok(ResumePlan { run_id, answers })
}

/// The request a pending record was recorded from, as an AG-UI interrupt lists it, with its kind:
/// an elicitation keeps its question, an unknown-outcome request its idempotency key; a tool
/// call's input is its JSON text again.
pub(crate) fn request_of(record: &ApprovalRecord) -> ApprovalRequest {
    let call = record.call_id.clone().zip(record.tool_name.clone()).map(|(call_id, name)| {
        let input = record.input.as_ref().unwrap_or(&Value::Null).to_string();
        ToolCall { call_id, name, input }
    });
    ApprovalRequest {
        request_id: record.request_id.clone(),
        reason: record.request_reason.clone().unwrap_or_default(),
        call,
        effect: record.effect,
        elicitation: record.elicitation.clone(),
        carry: None,
        outcome_unknown: record.outcome_unknown.clone(),
    }
}

/// Milliseconds since the Unix epoch in ISO 8601 UTC, as `toISOString` writes them for years 0 to
/// 9999. Computed by hand (days to civil date), so that this layer reads no ambient time.
pub(crate) fn iso_time(ms: i64) -> String {
    let (days, in_day) = (ms.div_euclid(86_400_000), ms.rem_euclid(86_400_000));
    let z = days + 719_468;
    let (era, doe) = (z.div_euclid(146_097), z.rem_euclid(146_097));
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);
    let (hours, minutes) = (in_day / 3_600_000, in_day / 60_000 % 60);
    let (seconds, millis) = (in_day / 1000 % 60, in_day % 1000);
    format!("{year:04}-{month:02}-{day:02}T{hours:02}:{minutes:02}:{seconds:02}.{millis:03}Z")
}
