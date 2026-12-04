// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Scorer results, cases and inputs (ADR 0004, section 5). A run is not scored rather than scored 0
//! when the scorer cannot judge it.

use lugos_core::{AgentEvent, LugosError, RunResult, Usage};
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::{Map, Value};

/// Why a run was not scored; a scorer that sets no code means `not_applicable` (ADR 0014, section 2).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
#[non_exhaustive]
pub enum NotScoredCode {
    /// The scorer does not apply to this case.
    NotApplicable,
    /// The output to judge is not valid.
    OutputInvalid,
    /// The judge model failed.
    JudgeFailed,
    /// The scorer itself failed.
    ScorerFailed,
}

impl NotScoredCode {
    /// The code as the reference writes it.
    #[must_use]
    pub fn as_str(self) -> &'static str {
        match self {
            Self::NotApplicable => "not_applicable",
            Self::OutputInvalid => "output_invalid",
            Self::JudgeFailed => "judge_failed",
            Self::ScorerFailed => "scorer_failed",
        }
    }
}

/// A score in [0, 1], or the reason why the run was not scored. Not scored is never 0.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum Outcome {
    /// The run was scored.
    Scored {
        /// The score, in [0, 1].
        score: f64,
    },
    /// The run was not scored.
    NotScored {
        /// Why.
        #[serde(rename = "notScored")]
        not_scored: String,
        /// The code of why, if the scorer gave one.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        code: Option<NotScoredCode>,
    },
}

/// A scorer's result: its outcome, and what a judge adds (its reasoning as `explanation`, its
/// `label` and its own `usage`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ScoreResult {
    /// The score, or why there is none.
    #[serde(flatten)]
    pub outcome: Outcome,
    /// The judge's reasoning.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub explanation: Option<String>,
    /// The judge's label.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    /// The judge's own usage.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub usage: Option<Usage>,
}

impl ScoreResult {
    /// A score, in [0, 1].
    #[must_use]
    pub fn scored(score: f64) -> Self {
        Self { outcome: Outcome::Scored { score }, explanation: None, label: None, usage: None }
    }

    /// Not scored, for `reason`, without a code.
    #[must_use]
    pub fn not_scored(reason: impl Into<String>) -> Self {
        let outcome = Outcome::NotScored { not_scored: reason.into(), code: None };
        Self { outcome, explanation: None, label: None, usage: None }
    }

    /// The same result with the not-scored `code` set; a score is returned unchanged.
    #[must_use]
    pub fn with_code(mut self, code: NotScoredCode) -> Self {
        if let Outcome::NotScored { code: slot, .. } = &mut self.outcome {
            *slot = Some(code);
        }
        self
    }

    /// The score, when the run was scored.
    #[must_use]
    pub fn score(&self) -> Option<f64> {
        match self.outcome {
            Outcome::Scored { score } => Some(score),
            Outcome::NotScored { .. } => None,
        }
    }
}

/// One tool call the model asked for: its arguments as JSON, or their text when not JSON.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum TrajectoryEntry {
    /// The arguments, parsed as JSON.
    Input {
        /// The tool's name.
        name: String,
        /// The arguments.
        input: Value,
    },
    /// The arguments' text, which is not JSON.
    Raw {
        /// The tool's name.
        name: String,
        /// The arguments' text.
        raw: String,
    },
}

impl TrajectoryEntry {
    /// The tool's name.
    #[must_use]
    pub fn name(&self) -> &str {
        match self {
            Self::Input { name, .. } | Self::Raw { name, .. } => name,
        }
    }
}

/// Reads a field that is present, so that JSON `null` is `Some(Value::Null)`.
fn present<'de, D: Deserializer<'de>>(deserializer: D) -> Result<Option<Value>, D::Error> {
    Value::deserialize(deserializer).map(Some)
}

/// What a case expects: the run's output and the tool calls the model asks for. `output` is
/// `Some(Value::Null)` for JSON `null` and `None` when absent; `fields` holds the other keys.
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
pub struct Expected {
    /// The expected output.
    #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
    pub output: Option<Value>,
    /// The expected tool calls.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub trajectory: Option<Vec<TrajectoryEntry>>,
    /// Any other key of the expected object, kept as read.
    #[serde(flatten)]
    pub fields: Map<String, Value>,
}

/// One case of a golden set. `should_abstain` labels the expected abstention, if known, and
/// `expected` the expected output and trajectory; `fields` holds whatever other keys the case has
/// (the reference's `JsonCase`), for the caller to read.
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EvalCase {
    /// The case's id, unique in its golden set.
    pub id: String,
    /// Whether the run should abstain, when labelled.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub should_abstain: Option<bool>,
    /// What the case expects.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expected: Option<Expected>,
    /// The case's other keys.
    #[serde(flatten)]
    pub fields: Map<String, Value>,
}

impl EvalCase {
    /// A case with only its id.
    #[must_use]
    pub fn new(id: impl Into<String>) -> Self {
        Self { id: id.into(), ..Self::default() }
    }
}

/// A run to score, borrowed: its events and the `RunResult` folded from them.
#[derive(Debug, Clone, Copy)]
pub struct ScoredRun<'a> {
    /// The run's events.
    pub events: &'a [AgentEvent],
    /// The run's result.
    pub result: &'a RunResult,
}

/// What a scorer receives: the case and the run of that case.
#[derive(Debug, Clone, PartialEq)]
pub struct ScorerInput {
    /// The case.
    pub case: EvalCase,
    /// The run's events.
    pub events: Vec<AgentEvent>,
    /// The run's result.
    pub result: RunResult,
}

impl ScorerInput {
    /// The input of `case` and the run of `events`, its result folded from them.
    #[must_use]
    pub fn new(case: EvalCase, events: Vec<AgentEvent>) -> Self {
        let result = RunResult::from_events(&events);
        Self { case, events, result }
    }

    /// The run, borrowed.
    #[must_use]
    pub fn run(&self) -> ScoredRun<'_> {
        ScoredRun { events: &self.events, result: &self.result }
    }
}

/// Fails when a scorer returned a score outside [0, 1]: a programming error of that scorer.
pub(crate) fn check_score(name: &str, result: ScoreResult) -> Result<ScoreResult, LugosError> {
    match result.score() {
        Some(score) if !(0.0..=1.0).contains(&score) => Err(LugosError::config(format!(
            "scorer {name} returned {}, outside [0, 1]",
            crate::domain::json::number(score)
        ))),
        _ => Ok(result),
    }
}

/// Fails on an empty name, which the golden-set report could not key.
#[allow(dead_code)] // `define_scorer` (M15 T21c2) calls it
pub(crate) fn check_name(name: &str) -> Result<String, LugosError> {
    if name.is_empty() {
        return Err(LugosError::config("a scorer needs a non-empty name"));
    }
    Ok(name.to_owned())
}
