// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Feedback records (ADR 0014, section 6): one JSON-safe record per scorer of a run, for a store
//! or an OpenTelemetry evaluation event. lugos holds no trace, span or response id: the caller
//! links them.

use super::json::to_json;
use super::report::by_name;
use super::score::{NotScoredCode, Outcome, ScoreResult};
use lugos_core::Clock;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

/// The caller's ids that tie a record to the scored run's trace, span or model response.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
#[non_exhaustive]
pub struct FeedbackLink {
    /// The trace's id.
    pub trace_id: Option<String>,
    /// The span's id.
    pub span_id: Option<String>,
    /// The model response's id.
    pub response_id: Option<String>,
}

/// One scorer's result for one run: `value` when scored, else `error` (a not-scored code) and
/// `reason`. `at` comes from the caller's clock.
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Feedback {
    /// The scored run's id.
    pub run_id: String,
    /// The scorer's name.
    pub name: String,
    /// When, in milliseconds since the Unix epoch.
    pub at: u64,
    /// The score, when scored.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub value: Option<f64>,
    /// The not-scored code, when not scored.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<NotScoredCode>,
    /// Why it was not scored.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    /// The judge's label.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    /// The judge's reasoning.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub explanation: Option<String>,
    /// The caller's trace id.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub trace_id: Option<String>,
    /// The caller's span id.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub span_id: Option<String>,
    /// The caller's model response id.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub response_id: Option<String>,
}

/// One record per scorer of `scores`, sorted by name in UTF-16 code-unit order, at the clock's
/// time; a not-scored result without a code reads as `not_applicable`.
#[must_use]
pub fn feedback_from(
    run_id: &str,
    scores: &BTreeMap<String, ScoreResult>,
    clock: &dyn Clock,
    link: Option<&FeedbackLink>,
) -> Vec<Feedback> {
    let at = clock.now();
    let link = link.cloned().unwrap_or_default();
    by_name(scores)
        .into_iter()
        .map(|(name, result)| {
            let (value, error, reason) = match &result.outcome {
                Outcome::Scored { score } => (Some(*score), None, None),
                Outcome::NotScored { not_scored, code } => (
                    None,
                    Some(code.unwrap_or(NotScoredCode::NotApplicable)),
                    Some(not_scored.clone()),
                ),
            };
            Feedback {
                run_id: run_id.to_owned(),
                name: name.clone(),
                at,
                value,
                error,
                reason,
                label: result.label.clone(),
                explanation: result.explanation.clone(),
                trace_id: link.trace_id.clone(),
                span_id: link.span_id.clone(),
                response_id: link.response_id.clone(),
            }
        })
        .collect()
}

/// Writes records as JSONL, one per line, numbers as ECMAScript writes them; the caller writes the
/// file.
#[must_use]
pub fn format_feedback(records: &[Feedback]) -> String {
    let mut text = String::new();
    for record in records {
        text.push_str(&to_json(record));
        text.push('\n');
    }
    text
}
