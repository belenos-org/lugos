// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! `conformance/fixtures/media/evals.json`, replayed (FR-PMD11; ADR 0026 §5): the cases
//! `case_from_run` gives for runs with media, the messages a judge's model receives for a case
//! whose input holds media parts, and the passages read from a `value` and a `content` result,
//! each equal to the reference's.

mod support;

use futures::StreamExt;
use futures::executor::block_on;
use lugos_core::{AgentEvent, Budget, RunInput, RunOptions, RunRecord};
use lugos_evals::{
    CitationsOptions, EvalCase, Forbidden, ForbiddenSourceOptions, JudgeOptions, JudgeScale,
    RunCase, RunSource, ScoreResult, ScorerInput, case_from_run, citations_in_context,
    judge_scorer, no_forbidden_source, pairwise_judge, pairwise_scorer,
};
use lugos_testing::{canonical, fake_model, fixed_clock, sequential_ids};
use serde_json::{Value, json};
use std::sync::Arc;
use support::agents::agent_of;
use support::event;

fn fixture() -> Value {
    let path =
        format!("{}/../../conformance/fixtures/media/evals.json", env!("CARGO_MANIFEST_DIR"));
    serde_json::from_str(&std::fs::read_to_string(path).expect("the fixture")).expect("JSON")
}

fn entries<'a>(value: &'a Value, what: &str) -> &'a Vec<Value> {
    value[what]["cases"].as_array().or_else(|| value[what]["runs"].as_array()).expect(what)
}

/// The events of a media run of the fixture, run with this crate's core.
fn events_of(run: &Value) -> Vec<AgentEvent> {
    let agent = &run["agent"];
    let setup = json!({
        "agent": agent, "model": run["model"], "tools": agent["tools"], "clock": agent["clock"],
        "ids": run["ids"],
    });
    let input: RunInput = serde_json::from_value(run["input"].clone()).expect("a run input");
    let handle = agent_of(&setup).run(input, RunOptions::default()).expect("the run starts");
    block_on(handle.collect())
}

fn as_json(value: &impl serde::Serialize) -> Value {
    serde_json::to_value(value).expect("JSON")
}

fn score_of(result: &ScoreResult) -> Value {
    let mut value = as_json(result);
    value.as_object_mut().expect("an object").retain(|key, _| key == "score");
    value
}

/// FR-PMD11: given records with a text-only input and with an image and a PDF, a judge over the
/// second and a retrieval tool returning tool content, when case_from_run, the judge and the
/// passages read them, then the first gives the same string as before M21, the second its parts;
/// the judge's model sees [image image/png] and [file application/pdf report.pdf] and no base64 or
/// URL; the content result yields no passages
#[test]
fn cases_judges_and_passages_with_media_equal_the_references() {
    let fixture = fixture();
    for entry in entries(&fixture, "cases") {
        let name = entry["name"].as_str().expect("a name");
        let case = match entry["from"].as_str() {
            Some("events") => {
                let input: RunInput =
                    serde_json::from_value(entry["run"]["input"].clone()).expect("a run input");
                let events = events_of(&entry["run"]);
                case_from_run(RunSource::Events { id: name, input: &input, events: &events })
            }
            _ => {
                let record: RunRecord =
                    serde_json::from_value(entry["record"].clone()).expect("a record");
                case_from_run(RunSource::Record { record: &record, id: None })
            }
        };
        assert_eq!(as_json(&case.expect("a case")), entry["case"], "{name}");
    }

    let forbidden = fixture["forbidden"].as_array().expect("the forbidden texts");
    for entry in entries(&fixture, "judges") {
        let name = entry["name"].as_str().expect("a name");
        let setup = &entry["judge"];
        let replies = serde_json::from_value(entry["replies"].clone()).expect("replies");
        let model = Arc::new(fake_model(replies));
        let mut options = JudgeOptions::new(
            setup["name"].as_str().expect("a name"),
            model.clone(),
            setup["rubric"].as_str().expect("a rubric"),
            Budget::new(setup["budget"]["maxSteps"].as_u64().expect("maxSteps")),
        );
        let clock = &setup["clock"];
        options.clock = Some(Arc::new(fixed_clock(
            clock["start"].as_u64().expect("a start"),
            clock["step"].as_u64().expect("a step"),
        )));
        options.ids = Some(Arc::new(sequential_ids(setup["ids"]["prefix"].as_str().expect("ids"))));
        let scorer = match (entry["scorer"].as_str(), setup["scale"]["kind"].as_str()) {
            (Some("pairwise"), _) => {
                let baseline = entry["baseline"].clone();
                pairwise_scorer(pairwise_judge(options).expect("a judge"), move |_| {
                    Some(baseline.clone())
                })
            }
            (_, Some("labels")) => {
                let labels = setup["scale"]["labels"].as_object().expect("labels");
                let labels = labels.iter().map(|(l, s)| (l.clone(), s.as_f64().expect("a score")));
                judge_scorer(options, JudgeScale::Labels(labels.collect()), false).expect("a judge")
            }
            _ => judge_scorer(options, JudgeScale::Score, false).expect("a judge"),
        };
        let case: RunCase = serde_json::from_value(entry["case"].clone()).expect("a run case");
        let events = vec![
            event(json!({ "type": "run.started", "runId": "run-1", "agent": "billing" })),
            event(
                json!({ "type": "run.finished", "stopReason": "end", "output": entry["output"] }),
            ),
        ];
        let result = block_on(scorer.score(&ScorerInput::new(EvalCase::from(case), events)));
        let result = as_json(&result.expect("a score"));
        assert_eq!(canonical(&result), canonical(&entry["result"]), "{name}");
        let requests: Vec<Value> =
            model.requests().iter().map(|request| as_json(&request.messages)).collect();
        assert_eq!(Value::Array(requests.clone()), entry["requests"], "{name}");
        // The material follows the preamble line: its `input` is the case input as rendered.
        for request in &requests {
            let text = request[1]["content"][0]["text"].as_str().expect("the material");
            let (_, material) = text.split_once('\n').expect("a preamble line");
            let material: Value = serde_json::from_str(material).expect("a JSON document");
            assert_eq!(material["input"], entry["rendered"], "{name}");
        }
        let seen = Value::Array(requests).to_string();
        for text in forbidden {
            assert!(!seen.contains(text.as_str().expect("a text")), "{name}: {text}");
        }
    }

    for entry in entries(&fixture, "passages") {
        let name = entry["name"].as_str().expect("a name");
        let events: Vec<AgentEvent> =
            serde_json::from_value(entry["events"].clone()).expect("the events");
        assert_eq!(as_json(&events_of(&entry["run"])), entry["events"], "{name}: the run");
        let cited: Vec<String> = serde_json::from_value(entry["cited"].clone()).expect("cited");
        let forbidden: Vec<String> =
            serde_json::from_value(entry["forbidden"].clone()).expect("forbidden");
        let input = ScorerInput::new(EvalCase::new(name), events);
        let citations =
            citations_in_context(CitationsOptions::new(Arc::new(move |_| cited.clone())));
        let options = ForbiddenSourceOptions::new(Forbidden::Ids(forbidden));
        let forbidding = no_forbidden_source(options).expect("a scorer");
        let results = &entry["results"];
        let scored = block_on(citations.score(&input)).expect("a score");
        assert_eq!(canonical(&score_of(&scored)), canonical(&results["citationsInContext"]));
        let scored = block_on(forbidding.score(&input)).expect("a score");
        assert_eq!(canonical(&score_of(&scored)), canonical(&results["noForbiddenSource"]));
    }
}
