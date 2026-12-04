// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/evals/test/usage/forbid-sources.test.ts
//!
//! Task: prove that a run never retrieves or cites a passage it must not see (drafts, another
//! tenant's documents): both forms of `forbidden`, edited and truncated retrieval results, on
//! recorded runs.

mod support;

use futures::executor::block_on;
use lugos_core::{AgentEvent, ErrorCode};
use lugos_evals::{
    Forbidden, ForbiddenSourceOptions, Passage, ScoreResult, Scorer, ScorerInput,
    no_forbidden_source,
};
use serde_json::{Value, json};
use std::sync::Arc;
use support::{cited_in_text, passage_from, recorded_run, tool_result};

fn passage(id: &str, status: &str) -> Passage {
    passage_from(id, json!({ "status": status }))
}

fn search(output: Value) -> AgentEvent {
    tool_result("search", output, "value")
}

fn found(passages: &[Passage]) -> AgentEvent {
    search(json!({ "abstain": passages.is_empty(), "passages": passages }))
}

/// A predicate on each retrieved passage: drafts must never reach the agent.
fn drafts() -> Forbidden {
    Forbidden::Predicate(Arc::new(|retrieved: &Passage| {
        retrieved.source.get("status") == Some(&json!("draft"))
    }))
}

fn options(forbidden: Forbidden, cited: bool, tool: Option<&str>) -> ForbiddenSourceOptions {
    let mut options = ForbiddenSourceOptions::new(forbidden);
    options.cited = cited.then(|| Arc::new(cited_in_text) as lugos_evals::CitedAccessor);
    options.tool = tool.map(str::to_owned);
    options
}

fn score(scorer: &Scorer, input: &ScorerInput) -> ScoreResult {
    block_on(scorer.score(input)).expect("a result")
}

/// FR-SC3: given a run that retrieved a forbidden passage, one with an edited retrieval result and
/// one with a truncated retrieval result, when noForbiddenSource scores them, then the first scores
/// 0, the edited one is unwrapped and scored, the truncated one is not scored and a run without
/// forbidden passages scores 1
#[test]
fn forbidden_edited_truncated_and_clean_runs() {
    let scorer = no_forbidden_source(options(drafts(), false, Some("search"))).expect("valid");

    let forbidden = recorded_run(
        vec![found(&[passage("refunds#0", "published"), passage("pricing#0", "draft")])],
        "An answer.",
    );
    // A tool call whose input a reviewer edited before it ran: `{ editedInput, output }`.
    let edited = recorded_run(
        vec![search(json!({
            "editedInput": { "query": "drafts too" },
            "output": { "abstain": false, "passages": [passage("pricing#1", "draft")] },
        }))],
        "An answer.",
    );
    // A result cut by a size limit may hide a draft, so the run cannot pass.
    let truncated = recorded_run(
        vec![search(
            json!({ "truncated": true, "originalBytes": 90_000, "preview": "{\"abstain\":false" }),
        )],
        "An answer.",
    );
    let clean = recorded_run(
        vec![found(&[passage("refunds#0", "published"), passage("hours#2", "published")])],
        "An answer.",
    );

    assert_eq!(scorer.name, "noForbiddenSource");
    assert_eq!(score(&scorer, &forbidden), ScoreResult::scored(0.0));
    assert_eq!(score(&scorer, &edited), ScoreResult::scored(0.0));
    assert_eq!(
        score(&scorer, &truncated),
        ScoreResult::not_scored("the result of tool search was truncated")
    );
    assert_eq!(score(&scorer, &clean), ScoreResult::scored(1.0));
}

/// given a list of forbidden passage ids and a cited accessor, when a run retrieves or cites one of
/// them, then it scores 0, and a run that retrieved nothing scores 1
#[test]
fn listed_ids_fail_when_retrieved_or_cited() {
    let listed = Forbidden::Ids(vec!["pricing#0".to_owned()]);
    let scorer = no_forbidden_source(options(listed, true, None)).expect("valid");
    let refunds = || vec![found(&[passage("refunds#0", "published")])];

    let retrieved = recorded_run(vec![found(&[passage("pricing#0", "published")])], "An answer.");
    assert_eq!(score(&scorer, &retrieved), ScoreResult::scored(0.0));
    // Cited from memory without being retrieved: the cited id alone is enough to fail.
    assert_eq!(
        score(&scorer, &recorded_run(refunds(), "See [pricing#0].")),
        ScoreResult::scored(0.0)
    );
    assert_eq!(
        score(&scorer, &recorded_run(refunds(), "See [refunds#0].")),
        ScoreResult::scored(1.0)
    );
    assert_eq!(score(&scorer, &recorded_run(vec![], "An answer.")), ScoreResult::scored(1.0));
}

/// given a predicate and a cited accessor, when noForbiddenSource is defined, then it throws
/// LugosConfigError (lugos-qo5): a predicate judges retrieved passages only, and to forbid
/// citations too the ids are listed
#[test]
fn a_predicate_with_a_cited_accessor_is_refused() {
    // A cited id alone is not a Passage, so a predicate could never judge it: the combination
    // would ignore `cited`, and is refused rather than silently weaker than it reads.
    let error = no_forbidden_source(options(drafts(), true, None)).expect_err("refused");
    assert_eq!(error.code, ErrorCode::ConfigInvalid);
    assert!(error.message.starts_with(
        "noForbiddenSource: cited is checked against a list of forbidden ids, not a predicate"
    ));
    // To forbid citations too, list the ids: the list form checks retrieved and cited ids.
    let by_id =
        no_forbidden_source(options(Forbidden::Ids(vec!["pricing#0".to_owned()]), true, None))
            .expect("valid");
    let run = recorded_run(vec![found(&[passage("refunds#0", "published")])], "See [pricing#0].");
    assert_eq!(score(&by_id, &run), ScoreResult::scored(0.0));
}

/// given the retrieval tool named, when another tool returns a draft or a truncated result, then
/// only the named tool counts and the run is scored
#[test]
fn only_the_named_tool_counts() {
    let scorer = no_forbidden_source(options(drafts(), false, Some("search"))).expect("valid");
    let run = recorded_run(
        vec![
            found(&[passage("refunds#0", "published")]),
            tool_result(
                "crm",
                json!({ "abstain": false, "passages": [passage("pricing#0", "draft")] }),
                "value",
            ),
            tool_result(
                "crm",
                json!({ "truncated": true, "originalBytes": 90_000, "preview": "" }),
                "value",
            ),
        ],
        "An answer.",
    );

    assert_eq!(score(&scorer, &run), ScoreResult::scored(1.0));
    // Without `tool`, every result in the citation shape counts, and a truncated one makes the run
    // not scored.
    let any_tool = no_forbidden_source(options(drafts(), false, None)).expect("valid");
    assert_eq!(
        score(&any_tool, &run),
        ScoreResult::not_scored("the result of tool crm was truncated")
    );
}
