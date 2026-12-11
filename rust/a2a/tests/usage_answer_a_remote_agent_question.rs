// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/a2a/test/usage/answer-a-remote-agent-question.test.ts
//!
//! Task: let a person answer the remote agent's question, maybe in another process. A remote task
//! in `INPUT_REQUIRED` interrupts the run with an elicitation: the agent's question and a one-field
//! form `{ reply }`. The state is JSON: store it, connect again later, and resume with the person's
//! reply, which goes to the same remote task. The remote agent here is a transport answering in
//! process.

mod support;

use futures::FutureExt;
use futures::executor::block_on;
use futures::future::{self, BoxFuture};
use lugos_a2a::{A2aConnection, A2aOptions, connect_a2a};
use lugos_core::{
    ApprovalAnswer, Approvals, BoxError, Elicitation, HttpRequest, HttpResponse, HttpTransport,
    RunOptions, RunResult, SerializedRunState, StopReason, Tool,
};
use serde_json::{Value, json};
use std::sync::{Arc, Mutex};
use support::{
    call_turn, code_of, respond_json, run, scripted_agent, text_turn, through_json, tool_results_in,
};

fn card() -> Value {
    json!({
        "name": "booking",
        "supportedInterfaces": [
            { "url": "http://booking.test/a2a", "protocolBinding": "JSONRPC", "protocolVersion": "1.0" },
        ],
    })
}

/// A remote booking agent: it asks each of `questions` in turn on the same task, then completes
/// the task with the replies it got. A question `None` is an ask without text.
struct BookingAgent {
    questions: Vec<Option<&'static str>>,
    sent: Mutex<Vec<Value>>,
}

impl BookingAgent {
    fn new(questions: Vec<Option<&'static str>>) -> Arc<Self> {
        Arc::new(Self { questions, sent: Mutex::default() })
    }

    fn sent(&self) -> Vec<Value> {
        self.sent.lock().expect("unpoisoned").clone()
    }

    fn answer(&self, request: &HttpRequest) -> HttpResponse {
        if request.method == "GET" {
            return respond_json(200, &card());
        }
        let envelope: Value = serde_json::from_slice(&request.body).expect("a JSON body");
        let mut sent = self.sent.lock().expect("unpoisoned");
        sent.push(envelope["params"]["message"].clone());
        let replies: Vec<String> = sent[1..]
            .iter()
            .map(|message| {
                let parts = message["parts"].as_array().cloned().unwrap_or_default();
                parts.iter().map(|part| part["text"].as_str().unwrap_or_default()).collect()
            })
            .collect();
        let asking = sent.len() <= self.questions.len();
        let mut status = json!({ "state": "TASK_STATE_COMPLETED" });
        if asking {
            status = json!({ "state": "TASK_STATE_INPUT_REQUIRED" });
            if let Some(question) = self.questions[sent.len() - 1] {
                status["message"] = json!({ "messageId": "q", "role": "ROLE_AGENT", "parts": [{ "text": question }] });
            }
        }
        let artifacts = if asking {
            json!([])
        } else {
            json!([{ "artifactId": "b", "parts": [{ "text": format!("Booked: {}.", replies.join(",")) }] }])
        };
        let task = json!({ "id": "task-1", "contextId": "context-1", "status": status, "artifacts": artifacts });
        respond_json(
            200,
            &json!({ "jsonrpc": "2.0", "id": envelope["id"], "result": { "task": task } }),
        )
    }
}

impl HttpTransport for BookingAgent {
    fn send(&self, request: HttpRequest) -> BoxFuture<'static, Result<HttpResponse, BoxError>> {
        future::ready(Ok(self.answer(&request))).boxed()
    }

    fn sleep(&self, _ms: u64) -> BoxFuture<'static, ()> {
        future::ready(()).boxed()
    }
}

/// Connects to `remote`, one tool call asking at most `max_rounds` times.
fn connect(remote: &Arc<BookingAgent>, max_rounds: u32) -> Arc<dyn Tool> {
    let mut options: A2aOptions = A2aOptions::new("http://booking.test", remote.clone());
    options.max_rounds = max_rounds;
    let connection: A2aConnection = block_on(connect_a2a(options)).expect("connected");
    connection.tool
}

/// The assistant of one process: its model calls the tool, and the run ends interrupted.
fn ask(tool: Arc<dyn Tool>) -> RunResult {
    let scripted = scripted_agent(vec![tool], vec![call_turn("booking", json!("Book a room."))]);
    run(&scripted.agent, "Book me a room.")
}

/// The state as another process reads it back from storage.
fn stored(state: Option<SerializedRunState>) -> SerializedRunState {
    through_json(&state.expect("the run interrupted"))
}

/// Resumes `state` with `answer` for its one request in a later process, whose model reads the
/// tool's result and ends: how the run ended, and the tool results it reported.
fn resume(
    tool: Arc<dyn Tool>,
    state: &SerializedRunState,
    answer: ApprovalAnswer,
) -> (RunResult, Vec<Value>) {
    let scripted = scripted_agent(vec![tool], vec![text_turn("Booked.")]);
    let approvals: Approvals =
        [(state.approvals[0].request_id.clone(), answer)].into_iter().collect();
    let handle = scripted.agent.resume(state, approvals, RunOptions::default()).expect("resumes");
    let result = block_on(handle.result());
    (result, tool_results_in(&scripted.model, 0))
}

fn reply(text: &str) -> ApprovalAnswer {
    ApprovalAnswer::Approved { input: None, content: Some(json!({ "reply": text })) }
}

/// given a remote task that asks which city, then asks again without text, when each interrupted
/// run is stored and resumed in another process with the person’s reply, then each reply goes to
/// the same task and the model gets the completed booking; with maxRounds: 1 the second ask ends
/// the tool call tool_failed
#[test]
fn resume_with_the_reply() {
    let remote = BookingAgent::new(vec![Some("Which city?"), None]);

    // max_rounds bounds how many times one tool call may ask: here, twice.
    let asked = ask(connect(&remote, 2));
    assert_eq!(asked.stop_reason, Some(StopReason::Interrupted));
    let mut state = stored(asked.state);
    let question = &state.approvals[0];
    // Show the question next to the tool call's name: the text is the remote agent's own.
    assert_eq!(question.call.as_ref().map(|call| call.name.as_str()), Some("booking"));
    let form = json!({
        "type": "object",
        "properties": { "reply": { "type": "string", "title": "Reply" } },
        "required": ["reply"],
    });
    let expected = Elicitation {
        message: "Which city?".to_owned(),
        requested_schema: form.as_object().cloned().expect("an object"),
    };
    assert_eq!(question.elicitation.as_ref(), Some(&expected));

    // Later, maybe in another process: connect again and resume with the person's reply.
    let (mut questions, mut outputs) = (Vec::new(), Vec::new());
    for text in ["Lyon", "Saturday"] {
        let pending = &state.approvals[0];
        questions.push(pending.elicitation.as_ref().map(|e| e.message.clone()));
        let (result, results) = resume(connect(&remote, 2), &state, reply(text));
        outputs.extend(results.iter().map(|result| result["output"].clone()));
        if result.stop_reason == Some(StopReason::Interrupted) {
            state = stored(result.state);
        } else {
            assert_eq!(result.stop_reason, Some(StopReason::End));
        }
    }
    // An ask without text is shown in the tool's name.
    assert_eq!(
        questions,
        [
            Some("Which city?".to_owned()),
            Some("The remote agent booking needs more input.".to_owned())
        ]
    );
    assert_eq!(
        outputs,
        [json!({ "text": "Booked: Lyon,Saturday.", "taskId": "task-1", "contextId": "context-1" })]
    );

    let sent = remote.sent();
    let (first, replies) = sent.split_first().expect("a first message");
    assert!(first.get("taskId").is_none(), "{first}");
    let continued: Vec<(Value, Value, Value)> = replies
        .iter()
        .map(|sent| (sent["taskId"].clone(), sent["contextId"].clone(), sent["parts"].clone()))
        .collect();
    assert_eq!(
        continued,
        [
            (json!("task-1"), json!("context-1"), json!([{ "text": "Lyon" }])),
            (json!("task-1"), json!("context-1"), json!([{ "text": "Saturday" }])),
        ]
    );
    // Same tool call, next round: the messageId ends with the round, 0, then 1, then 2.
    let key = first["messageId"].as_str().expect("a messageId").to_owned();
    let stem = key.strip_suffix(":0").expect("the messageId ends with :0");
    let ids: Vec<Value> = sent.iter().map(|sent| sent["messageId"].clone()).collect();
    assert_eq!(ids, [json!(key), json!(format!("{stem}:1")), json!(format!("{stem}:2"))]);

    // With max_rounds 1, the second ask is a tool_failed value for the model, not a question.
    let strict = BookingAgent::new(vec![Some("Which city?"), Some("Which day?")]);
    let first_ask = ask(connect(&strict, 1));
    assert_eq!(first_ask.stop_reason, Some(StopReason::Interrupted));
    let (capped, results) = resume(connect(&strict, 1), &stored(first_ask.state), reply("Lyon"));
    assert_eq!(capped.stop_reason, Some(StopReason::End));
    let codes: Vec<Option<String>> = results.iter().map(code_of).collect();
    assert_eq!(codes, [Some("tool_failed".to_owned())]);
    // The model is told why: the remote agent asked more than max_rounds times.
    let told: Vec<Value> = results.iter().map(|result| result["output"].clone()).collect();
    assert!(Value::Array(told.clone()).to_string().contains("more than 1 time"), "{told:?}");
}

/// given a question, when the person denies it, answers with more than a reply, or the stored state
/// was altered, then the tool call ends denied, input_invalid or tool_failed and nothing more is
/// sent
#[test]
fn deny_or_alter() {
    let remote = BookingAgent::new(vec![Some("Which city?")]);
    let asked = ask(connect(&remote, 10));
    let state = stored(asked.state);

    let results =
        |start: &SerializedRunState, answer: ApprovalAnswer| -> Vec<(Value, Option<String>)> {
            let (result, results) = resume(connect(&remote, 10), start, answer);
            assert_eq!(result.stop_reason, Some(StopReason::End));
            results.iter().map(|result| (result["kind"].clone(), code_of(result))).collect()
        };

    // Denied: the model is told, and the remote task is not (it waits until it expires).
    let denied = results(
        &state,
        ApprovalAnswer::Denied { reason: Some("Not now.".to_owned()), action: None },
    );
    let kinds: Vec<Value> = denied.into_iter().map(|(kind, _)| kind).collect();
    assert_eq!(kinds, [json!("denied")]);
    // The answer must hold only a string reply.
    let content = json!({ "reply": "Lyon", "city": "Lyon" });
    let extra = results(&state, ApprovalAnswer::Approved { input: None, content: Some(content) });
    assert_eq!(extra, [(json!("error"), Some("input_invalid".to_owned()))]);
    // A state edited outside lugos: its stored round is not one lugos wrote.
    let mut altered = state.clone();
    for request in &mut altered.approvals {
        request.carry = Some(json!({ "taskId": "task-1", "contextId": "context-1", "round": 1.5 }));
    }
    let edited = results(&altered, reply("Lyon"));
    assert_eq!(edited, [(json!("error"), Some("tool_failed".to_owned()))]);
    assert_eq!(remote.sent().len(), 1);
}
