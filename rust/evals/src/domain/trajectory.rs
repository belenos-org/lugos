// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Trajectories and their matching (ADR 0014, sections 3 and 4). A trajectory is a multiset of
//! tool calls: a call repeated twice must be matched twice, by a maximum bipartite matching.

use super::score::{NotScoredCode, ScoreResult, ScorerInput, TrajectoryEntry};
use lugos_core::{AgentEvent, ToolCall};
use serde_json::Value;
use std::collections::BTreeMap;
use std::sync::Arc;

/// How a trajectory's order is compared, named from the actual run.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[non_exhaustive]
pub enum TrajectoryOrder {
    /// The same calls in the same order.
    Same,
    /// The same calls in any order.
    AnyOrder,
    /// The run includes every expected call, and may make others.
    Includes,
    /// The run makes only expected calls, and may skip some.
    OnlyExpected,
}

/// How a tool call's arguments are compared.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
#[non_exhaustive]
pub enum ArgsMode {
    /// Deep equality.
    #[default]
    Exact,
    /// Not compared.
    Ignore,
    /// The expected keys only, at every depth of an object.
    Partial,
}

/// A comparator of the actual and the expected arguments.
pub type ArgsComparator = Arc<dyn Fn(&Value, &Value) -> bool + Send + Sync>;

/// A tool's own rule: an argument mode, or a comparator of the actual and expected arguments (the
/// arguments' text as a JSON string when either is not JSON).
#[derive(Clone)]
pub enum ArgsRule {
    /// A mode.
    Mode(ArgsMode),
    /// A comparator.
    Compare(ArgsComparator),
}

/// `args` defaults to [`ArgsMode::Exact`]; a rule in `tools`, keyed by tool name, wins over it.
#[derive(Clone)]
#[non_exhaustive]
pub struct TrajectoryOptions {
    /// How the order is compared.
    pub order: TrajectoryOrder,
    /// How arguments are compared, unless a tool has its own rule.
    pub args: ArgsMode,
    /// Each tool's own rule.
    pub tools: BTreeMap<String, ArgsRule>,
}

impl TrajectoryOptions {
    /// Options comparing the order as `order`, arguments exactly.
    #[must_use]
    pub fn new(order: TrajectoryOrder) -> Self {
        Self { order, args: ArgsMode::Exact, tools: BTreeMap::new() }
    }
}

/// The entry of one tool call: its input parsed as JSON, or kept as `raw` text.
pub(crate) fn trajectory_entry(call: &ToolCall) -> TrajectoryEntry {
    match serde_json::from_str(&call.input) {
        Ok(input) => TrajectoryEntry::Input { name: call.name.clone(), input },
        Err(_) => TrajectoryEntry::Raw { name: call.name.clone(), raw: call.input.clone() },
    }
}

/// The tool calls the model asked for, in order: denied ones included.
pub(crate) fn trajectory_of(events: &[AgentEvent]) -> Vec<TrajectoryEntry> {
    events
        .iter()
        .filter_map(|event| match event {
            AgentEvent::ToolCall { call } => Some(trajectory_entry(call)),
            _ => None,
        })
        .collect()
}

/// Deep equality of JSON values, numbers compared as doubles, or with `partial` of the expected
/// keys only; key order is free.
pub(crate) fn equal(a: &Value, b: &Value, partial: bool) -> bool {
    match (a, b) {
        (Value::Array(a), Value::Array(b)) => {
            a.len() == b.len() && a.iter().zip(b).all(|(x, y)| equal(x, y, false))
        }
        (Value::Array(_), _) | (_, Value::Array(_)) => false,
        (Value::Object(a), Value::Object(b)) => {
            (partial || a.len() == b.len())
                && b.iter()
                    .all(|(key, wanted)| a.get(key).is_some_and(|got| equal(got, wanted, partial)))
        }
        (Value::Number(x), Value::Number(y)) => x.as_f64() == y.as_f64(),
        _ => a == b,
    }
}

fn args_match(actual: &TrajectoryEntry, expected: &TrajectoryEntry, rule: &ArgsRule) -> bool {
    use TrajectoryEntry::{Input, Raw};
    match (actual, expected, rule) {
        (_, _, ArgsRule::Mode(ArgsMode::Ignore)) => true,
        (Input { input: a, .. }, Input { input: b, .. }, ArgsRule::Compare(compare)) => {
            compare(a, b)
        }
        (Input { input: a, .. }, Input { input: b, .. }, ArgsRule::Mode(mode)) => {
            equal(a, b, *mode == ArgsMode::Partial)
        }
        (_, _, ArgsRule::Compare(compare)) => {
            let text = |entry: &TrajectoryEntry| match entry {
                Input { input, .. } => input.clone(),
                Raw { raw, .. } => Value::String(raw.clone()),
            };
            compare(&text(actual), &text(expected))
        }
        (Raw { raw: a, .. }, Raw { raw: b, .. }, ArgsRule::Mode(_)) => a == b,
        _ => false,
    }
}

/// The size of a maximum matching between `left` and `right` items (augmenting paths).
fn max_matching(left: usize, right: usize, fits: &dyn Fn(usize, usize) -> bool) -> usize {
    fn assign(
        i: usize,
        seen: &mut [bool],
        owner: &mut [Option<usize>],
        fits: &dyn Fn(usize, usize) -> bool,
    ) -> bool {
        for j in 0..seen.len() {
            if seen[j] || !fits(i, j) {
                continue;
            }
            seen[j] = true;
            if owner[j].is_none_or(|holder| assign(holder, seen, owner, fits)) {
                owner[j] = Some(i);
                return true;
            }
        }
        false
    }
    let mut owner = vec![None; right];
    (0..left).filter(|i| assign(*i, &mut vec![false; right], &mut owner, fits)).count()
}

/// 1 when the run's tool calls match `case.expected.trajectory` under `options`, else 0; a case
/// without an expected trajectory is not scored (`not_applicable`).
pub(crate) fn score_trajectory(input: &ScorerInput, options: &TrajectoryOptions) -> ScoreResult {
    let Some(expected) = input.case.expected.as_ref().and_then(|e| e.trajectory.as_ref()) else {
        let reason = format!("case {} has no expected trajectory", input.case.id);
        return ScoreResult::not_scored(reason).with_code(NotScoredCode::NotApplicable);
    };
    let actual = trajectory_of(&input.events);
    let global = ArgsRule::Mode(options.args);
    let fits = |i: usize, j: usize| match (actual.get(i), expected.get(j)) {
        (Some(call), Some(wanted)) if call.name() == wanted.name() => {
            args_match(call, wanted, options.tools.get(wanted.name()).unwrap_or(&global))
        }
        _ => false,
    };
    let matched = || max_matching(actual.len(), expected.len(), &fits);
    let passed = match options.order {
        TrajectoryOrder::Same => {
            actual.len() == expected.len() && (0..actual.len()).all(|i| fits(i, i))
        }
        TrajectoryOrder::AnyOrder => actual.len() == expected.len() && matched() == actual.len(),
        TrajectoryOrder::Includes => matched() == expected.len(),
        TrajectoryOrder::OnlyExpected => matched() == actual.len(),
    };
    ScoreResult::scored(if passed { 1.0 } else { 0.0 })
}
