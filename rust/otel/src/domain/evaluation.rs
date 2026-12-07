// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! The evaluation event of semantic-conventions-genai v0.1.0 (ADR 0014, section 6), built from a
//! feedback record. The judge's explanation is recorded only on request, the free-text reason
//! never.

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};

use super::spans::{Redact, RedactWhere};

/// The fields of a feedback record that the evaluation event reads; a whole feedback record, as
/// JSON, reads as one (its other fields are ignored).
#[derive(Debug, Clone, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
#[non_exhaustive]
pub struct Evaluation {
    /// The scorer's name.
    pub name: String,
    /// The score.
    #[serde(default)]
    pub value: Option<f64>,
    /// The score's label.
    #[serde(default)]
    pub label: Option<String>,
    /// The judge's explanation, which may quote user content.
    #[serde(default)]
    pub explanation: Option<String>,
    /// The not-scored code.
    #[serde(default)]
    pub error: Option<String>,
    /// The id of the scored model response.
    #[serde(default)]
    pub response_id: Option<String>,
}

impl Evaluation {
    /// The record of scorer `name`, with nothing else.
    #[must_use]
    pub fn new(name: impl Into<String>) -> Self {
        Self { name: name.into(), ..Self::default() }
    }
}

/// A log-based event: the caller emits it through its own Logs API.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[non_exhaustive]
pub struct EvaluationEvent {
    /// `gen_ai.evaluation.result`.
    pub name: String,
    /// The event's attributes, strings and numbers.
    pub attributes: Map<String, Value>,
}

/// Whether the evaluation event records the explanation.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
#[non_exhaustive]
pub enum EvaluationContent {
    /// No content: the default.
    #[default]
    None,
    /// The judge's explanation too.
    Event,
}

/// The options of [`evaluation_event`]: start from `default()` (no content, no redaction).
#[derive(Clone, Default)]
#[non_exhaustive]
pub struct EvaluationEventOptions {
    /// Whether the event records the explanation.
    pub content: EvaluationContent,
    /// The caller's redaction of the recorded explanation, called with [`RedactWhere::Assistant`].
    pub redact: Option<Redact>,
}

/// The `gen_ai.evaluation.result` event of `record`. `error.type` is one of the four not-scored
/// codes, any other value `_OTHER`. With [`EvaluationContent::Event`] the explanation is recorded,
/// as `redact(explanation, RedactWhere::Assistant)` when `redact` is given (ADR 0020, section 6).
#[must_use]
pub fn evaluation_event(record: &Evaluation, options: EvaluationEventOptions) -> EvaluationEvent {
    let EvaluationEventOptions { content, redact } = options;
    let mut attributes = Map::new();
    let mut put = |key: &str, value: Option<Value>| {
        if let Some(value) = value {
            attributes.insert(key.to_owned(), value);
        }
    };
    put("gen_ai.evaluation.name", Some(json!(record.name)));
    put("gen_ai.evaluation.score.value", record.value.map(|value| json!(value)));
    put("gen_ai.evaluation.score.label", record.label.as_ref().map(|label| json!(label)));
    let explanation = record.explanation.as_ref().filter(|_| content == EvaluationContent::Event);
    let explanation = explanation.map(|text| match &redact {
        Some(redact) => json!(redact(text, RedactWhere::Assistant)),
        None => json!(text),
    });
    put("gen_ai.evaluation.explanation", explanation);
    put("gen_ai.response.id", record.response_id.as_ref().map(|id| json!(id)));
    let code = |error: &String| {
        if CODES.contains(&error.as_str()) { json!(error) } else { json!("_OTHER") }
    };
    put("error.type", record.error.as_ref().map(code));
    EvaluationEvent { name: "gen_ai.evaluation.result".to_owned(), attributes }
}

/// The not-scored codes.
const CODES: [&str; 4] = ["not_applicable", "output_invalid", "judge_failed", "scorer_failed"];
