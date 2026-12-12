// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/ag-ui/test/acceptance/claim-release.test.ts
//!
//! The claim of a resumed run given back when no work can have happened (ADR 0020, section 4):
//! FR-FU6 and FR-FU7, with test agents whose streams are scripted, as an audited or durable run
//! gives them, and save port doubles.

mod support;

use futures::stream::{self, StreamExt};
use futures::{FutureExt, future};
use lugos_ag_ui::{AguiHandlerOptions, AguiResume, AguiRun, RunnableAgent, agui_handler};
use lugos_core::{
    AgentEvent, Approvals, ErrorCode, LugosError, RunOptions, SavePort, SerializedRunState,
};
use serde_json::{Value, json};
use std::sync::Arc;
use support::{
    SavePortDouble, Seen, Tasks, parse_frames, post, push, read_text, resume_body, seen, start,
    types_of, yield_now,
};

const REQUEST_ID: &str = "request-publish";
const RUN_ID: &str = "run-1";

/// A run interrupted for approval on a `publish` tool call, or, without `tool`, by a
/// `before_model` hook: its request is then about no tool call.
fn stored(tool: bool) -> SerializedRunState {
    let call = json!({ "callId": "call-publish", "name": "publish", "input": "{}" });
    let mut request = json!({ "requestId": REQUEST_ID, "reason": "approval_required" });
    if tool {
        (request["call"], request["effect"]) = (call.clone(), json!("write"));
    }
    let state = json!({
        "version": 1,
        "runId": RUN_ID,
        "agent": "assistant",
        "messages": [{ "role": "user", "content": [{ "type": "text", "text": "Publish it." }] }],
        "step": 1,
        "usage": { "inputTokens": 10, "outputTokens": 5 },
        "pendingToolCalls": if tool { json!([call]) } else { json!([]) },
        "toolResults": [],
        "approvals": [request],
    });
    serde_json::from_value(state).expect("a state")
}

fn event(event: Value) -> AgentEvent {
    serde_json::from_value(event).expect("an event")
}

fn started() -> AgentEvent {
    event(json!({ "type": "run.started", "runId": RUN_ID, "agent": "assistant" }))
}

fn usage() -> AgentEvent {
    event(json!({ "type": "usage", "usage": { "inputTokens": 3, "outputTokens": 0 } }))
}

fn refused(code: &str) -> AgentEvent {
    let error = json!({ "name": "LugosError", "message": code, "code": code });
    event(json!({ "type": "run.error", "error": error }))
}

/// A test agent whose run first logs `before` (as a resume runs its cleared tool calls before its
/// first event), then yields `events`, logging each event's type just before it yields it; with
/// no event it refuses the resume.
#[derive(Clone)]
struct Yielding {
    before: Option<&'static str>,
    events: Vec<AgentEvent>,
    log: Seen<String>,
}

impl RunnableAgent<()> for Yielding {
    fn name(&self) -> &str {
        "assistant"
    }

    fn run(&self, _: String, _: RunOptions) -> Result<AguiRun, LugosError> {
        Err(LugosError::new(ErrorCode::ConfigInvalid, "only resumes run here"))
    }

    fn resume(
        &self,
        _: &SerializedRunState,
        _: Approvals,
        _: RunOptions,
    ) -> Result<AguiRun, LugosError> {
        if self.events.is_empty() {
            return Err(LugosError::new(ErrorCode::ConfigInvalid, "refused"));
        }
        let (log, before) = (self.log.clone(), self.before);
        let events = stream::iter(self.events.clone()).inspect(move |event| {
            if let (AgentEvent::RunStarted { .. }, Some(before)) = (event, before) {
                push(&log, before.to_owned());
            }
            push(&log, type_of(event));
        });
        Ok(AguiRun::new(events.boxed()))
    }
}

fn type_of(event: &AgentEvent) -> String {
    json!(event)["type"].as_str().expect("a type").to_owned()
}

/// What a resume is served with.
#[derive(Debug, Clone, Copy)]
struct Resumed {
    /// Whether the stored request is about a tool call.
    tool: bool,
    approved: bool,
    durable: bool,
}

/// Serves one resume whose run yields `events`, with a `release` that logs `released`, then
/// fails when `failing`: the response's status and text, and the log.
fn serve(
    (before, events): (Option<&'static str>, &[AgentEvent]),
    resumed: Resumed,
    failing: bool,
) -> (u16, String, Vec<String>) {
    let (tasks, log) = (Tasks::default(), Seen::default());
    let agent = Yielding { before, events: events.to_vec(), log: log.clone() };
    let mut options = AguiHandlerOptions::new(agent, start, tasks.spawn());
    let released = log.clone();
    options.resume = Some(Arc::new(move |_| {
        let answer = if resumed.approved { "approved" } else { "denied" };
        let approvals = serde_json::from_value(json!({ REQUEST_ID: { "answer": answer } }));
        let mut given = AguiResume::new(stored(resumed.tool), approvals.expect("answers"), ());
        if resumed.durable {
            given.durable =
                Some(SavePortDouble::new("durable", &Arc::default()) as Arc<dyn SavePort>);
        }
        let log = released.clone();
        given.release = Some(Box::new(move || {
            async move {
                yield_now().await;
                push(&log, "released".to_owned());
                if failing { Err("the store is down".into()) } else { Ok(()) }
            }
            .boxed()
        }));
        future::ready(Ok(given.into())).boxed()
    }));
    let response = post(&agui_handler(options), &resume_body("r2", &[REQUEST_ID]));
    let response = tasks.block_on(response);
    let text = tasks.block_on(read_text(response.body));
    assert_eq!(tasks.open(), 0);
    let log = seen(&log);
    (response.status, text, log)
}

const DENIED: Resumed = Resumed { tool: true, approved: false, durable: false };
const APPROVED: Resumed = Resumed { tool: true, approved: true, durable: false };

/// FR-FU6: given aguiHandler serving resumes with release whose run emits run.started, then only
/// usage events or none, then run.error (codes audit_failed, run_store_failed, lease_lost), for a
/// resume whose approvals approve no tool call, durable or not (a denial, or an approval of a
/// request about no tool call), when each resume is served, then release is called exactly once,
/// after the run emitted its terminal event; the client receives RUN_STARTED and RUN_ERROR with the
/// code; and a release that rejects leaves the response unchanged
#[test]
fn fr_fu6_a_run_refused_at_its_start_gives_its_claim_back() {
    let resumes = [
        Resumed { durable: true, ..DENIED },
        DENIED,
        Resumed { tool: false, approved: true, durable: false },
    ];
    for code in ["audit_failed", "run_store_failed", "lease_lost"] {
        for between in 0..3 {
            for resumed in resumes {
                let mut events = vec![started()];
                events.extend(std::iter::repeat_with(usage).take(between));
                events.push(refused(code));
                let (status, text, log) = serve((None, &events), resumed, false);

                assert_eq!(status, 200);
                let mut expected: Vec<String> = events.iter().map(type_of).collect();
                expected.push("released".to_owned());
                assert_eq!(log, expected, "{code} {resumed:?}");
                let frames = parse_frames(&text);
                // Each usage event is a CUSTOM frame of its own.
                let mut types = vec!["RUN_STARTED"];
                types.extend(std::iter::repeat_n("CUSTOM", between));
                types.push("RUN_ERROR");
                assert_eq!(types_of(&frames), types);
                assert_eq!(frames.last().map(|last| &last["code"]), Some(&json!(code)));

                // The same resume with a release that fails: the response is the same.
                let (again, failed, log) = serve((None, &events), resumed, true);
                assert_eq!(log, expected);
                assert_eq!((again, failed), (status, text));
            }
        }
    }
}

/// FR-FU7: given resumes served with release: a resume that approved a tool call, durable or not,
/// refused by an audit sink before its first pull; the same resume whose approved tool ran and
/// whose afterTool decision entry the sink refused; a resume whose run emits step.started or
/// tool.result before run.error; one that finishes; one whose agent.run throws, when they are
/// served, then release is not called in the first four, and the fifth awaits release, then answers
/// 500
#[test]
fn fr_fu7_a_run_that_may_have_worked_keeps_its_claim() {
    // Refused before its first pull: the handler cannot tell it from the next case. A durable
    // resume is no exception: its approved read tool may have run with nothing saved.
    let events = [started(), refused("audit_failed")];
    let (_, before_pull, log) = serve((None, &events), APPROVED, false);
    assert_eq!(log, ["run.started", "run.error"]);
    let (_, _, log) = serve((None, &events), Resumed { durable: true, ..APPROVED }, false);
    assert_eq!(log, ["run.started", "run.error"]);
    assert_eq!(types_of(&parse_frames(&before_pull)), ["RUN_STARTED", "RUN_ERROR"]);

    // The approved tool ran, then the sink refused its `after_tool` decision entry: the client
    // sees the same two events, and releasing would let a second resume run the tool again.
    let (_, tool_ran, log) = serve((Some("publish"), &events), APPROVED, false);
    assert_eq!(log, ["publish", "run.started", "run.error"]);
    assert_eq!(tool_ran, before_pull);

    // Runs that made progress before their error, durable or approving no tool call.
    let result = json!({
        "callId": "call-publish", "name": "publish", "kind": "denied", "output": "denied",
    });
    let progress = [
        event(json!({ "type": "step.started", "step": 1 })),
        event(json!({ "type": "tool.result", "result": result })),
    ];
    for resumed in [Resumed { durable: true, ..APPROVED }, DENIED] {
        for event in &progress {
            let events = [started(), usage(), event.clone(), refused("audit_failed")];
            let (_, _, log) = serve((None, &events), resumed, false);
            assert_eq!(log, ["run.started", "usage", &type_of(event), "run.error"]);
        }
        let finished = event(json!({ "type": "run.finished", "stopReason": "denied" }));
        let (_, _, log) = serve((None, &[started(), finished]), resumed, false);
        assert_eq!(log, ["run.started", "run.finished"]);
    }

    // The agent refuses the resume: release is awaited, then 500, as before.
    let (status, _, log) = serve((None, &[]), DENIED, false);
    assert_eq!((status, log), (500, vec!["released".to_owned()]));
}
