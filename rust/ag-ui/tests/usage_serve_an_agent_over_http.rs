// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/elysia/test/usage/serve-an-agent-over-http.test.ts
//!
//! Task: serve agents at `POST <prefix>/agents/<name>/runs`. This file shows the options without
//! approvals, `activities` for custom frames, the refusals before a run starts, the errors of a
//! router that cannot be built, and several agents in one router, each resumed only on its own
//! route.

mod support;

use lugos_ag_ui::{
    AguiActivity, AguiApprovals, AguiRouterOptions, AguiStart, AguiStartContext, AguiStarted,
    agui_router,
};
use lugos_core::{Agent, AgentEvent, AgentOptions, Budget, ErrorCode, LugosError, define_agent};
use lugos_hitl::memory_approval_store;
use lugos_testing::fake_model;
use serde_json::{Map, Value, json};
use std::sync::Arc;
use support::router::{
    Log, MovableClock, agent_over, approval_tool, approvals, approve, desk_over, raw,
    resume_request, run_request, send, text_turn, tool_turn,
};
use support::{Tasks, done, parse_frames, publish, reply, respond, run_body, scripted, seen, tool};

/// given an agent with a lookup tool mounted under /ai with an activities function, when a browser
/// posts a question, then the stream runs from RUN_STARTED to RUN_FINISHED with success, carries
/// the answer and an ACTIVITY_SNAPSHOT for the tool result, and an unknown agent gets 404 with no
/// stream
#[test]
fn a_browser_runs_an_agent() {
    // A read tool runs without an approval.
    let lookup = tool("lookup", json!({ "title": "Harbour festival", "words": 812 }));
    let script = vec![
        reply(&[], &[("call-1", "lookup", "{\"slug\":\"harbour\"}")]),
        reply(&["It has 812 words."], &[]),
    ];
    let (reader, model) = scripted(script, vec![lookup]);
    // The run's input is the last user message: user content, never instructions.
    let start = |ctx: AguiStartContext| {
        let last = ctx.body.messages.iter().rfind(|message| message.role == "user");
        let question = last.and_then(|message| message.rest.get("content")?.as_str());
        done(match question {
            Some(question) => AguiStart::new(question, ()).into(),
            None => AguiStarted::Respond(respond(400, "No question.")),
        })
    };
    let tasks = Tasks::default();
    let mut options = AguiRouterOptions::new(start, tasks.spawn());
    options.agents.insert("reader".to_owned(), Arc::new(reader));
    // Custom frames for your front end, here a card for each tool result.
    options.activities = Some(Arc::new(|event| {
        let AgentEvent::ToolResult { result, .. } = event else { return None };
        Some(AguiActivity {
            message_id: format!("card-{}", result.call_id),
            activity_type: "tool-card".to_owned(),
            content: Map::from_iter([("tool".to_owned(), json!(result.name))]),
            replace: None,
        })
    }));
    options.prefix = "/ai".to_owned();
    let serve = agui_router(options).expect("a router");
    let post = |agent: &str, body: &Value| {
        send(&tasks, &serve, raw("POST", &format!("/ai/agents/{agent}/runs"), None, body))
    };
    let mut body = run_body("browser-run-1");
    body["messages"][0]["content"] = json!("How long is the harbour article?");

    let run = post("reader", &body);

    assert_eq!(run.content_type.as_deref(), Some("text/event-stream"));
    assert_eq!(run.events[0]["type"], "RUN_STARTED");
    assert_eq!(
        (&run.events[0]["threadId"], &run.events[0]["runId"]),
        (&body["threadId"], &body["runId"])
    );
    assert!(run.events.contains(&json!({
        "type": "ACTIVITY_SNAPSHOT",
        "messageId": "card-call-1",
        "activityType": "tool-card",
        "content": { "tool": "lookup" },
    })));
    assert!(run.events.iter().any(|event| event["delta"] == "It has 812 words."));
    assert!(run.succeeded());
    let asked = json!(model.requests()[0].messages.iter().collect::<Vec<_>>());
    assert_eq!(asked[0]["content"][0]["text"], "How long is the harbour article?");

    // Before a run starts, a refusal is an HTTP status with no event stream.
    let unknown = post("ghost", &run_body("r2"));
    assert_eq!((unknown.status, &*unknown.text), (404, "Unknown agent."));
    assert_ne!(unknown.content_type.as_deref(), Some("text/event-stream"));
    assert_eq!(post("reader", &json!({ "messages": "not AG-UI" })).status, 400);
}

/// An agent that only has a name.
fn named(name: &str) -> Agent<String> {
    let mut options = AgentOptions::default();
    options.name = name.to_owned();
    define_agent(Arc::new(fake_model(Vec::new())), Budget::new(2), options).expect("an agent")
}

/// FR-EL7: given approvals missing a hook, two agents with one name, and a plugin without
/// approvals, when it is built and used, then the missing hooks and the shared name throw
/// LugosConfigError, an unknown agent gets 404, and without approvals the queue is 404, a resume
/// 400 and an interrupt a RUN_ERROR
#[test]
fn a_router_fails_closed() {
    let tasks = Tasks::default();
    let options = || {
        let start = |_| done(AguiStart::new("Publish.", String::new()).into());
        AguiRouterOptions::<String>::new(start, tasks.spawn())
    };
    let refused = |options| -> LugosError { agui_router(options).err().expect("refused") };

    // Approvals fail closed: each hook is required, and a router that misses one is never built.
    let desk = desk_over(&Arc::new(memory_approval_store()), &MovableClock::new(0));
    let mut hooks = AguiApprovals::new(desk.clone());
    for missing in ["actor", "can_answer", "assign"] {
        let mut options = options();
        options.approvals = Some(hooks.clone());
        let error = refused(options);
        assert_eq!(error.code, ErrorCode::ConfigInvalid);
        assert!(error.message.contains(&format!("approvals.{missing} is required")), "{error}");
        let all = approvals(desk.clone());
        match missing {
            "actor" => hooks.actor = all.actor,
            "can_answer" => hooks.can_answer = all.can_answer,
            _ => hooks.assign = all.assign,
        }
    }
    let mut complete = options();
    complete.approvals = Some(hooks);
    assert!(agui_router(complete).is_ok());

    // A stored run records its agent's name, so two agents sharing one would accept each other's
    // resumes.
    let mut shared = options();
    for route in ["first", "second"] {
        shared.agents.insert(route.to_owned(), Arc::new(named("twin")));
    }
    let error = refused(shared);
    assert_eq!(error.code, ErrorCode::ConfigInvalid);
    assert!(error.message.contains("'twin'"), "{error}");

    // A router without approvals. Nobody could answer the request, so the run must not look
    // resumable.
    let script = vec![reply(&[], &[("call-1", "publish", "{}")])];
    let start = |_| done(AguiStart::new("Publish.", ()).into());
    let mut options = AguiRouterOptions::new(start, tasks.spawn());
    options.agents.insert("writer".to_owned(), Arc::new(scripted(script, vec![publish()]).0));
    let serve = agui_router(options).expect("a router");
    let run = send(&tasks, &serve, run_request("alice", "r1"));
    assert_eq!(run.status, 200);
    assert_eq!(run.last()["type"], "RUN_ERROR");
    assert_eq!(run.last()["code"], "interrupt_not_recorded");
    assert!(parse_frames(&run.text).iter().all(|event| event["type"] != "RUN_FINISHED"));

    let resume = resume_request("writer", None, "r2", &[approve("any")]);
    assert_eq!(send(&tasks, &serve, resume).status, 400);
    assert_eq!(send(&tasks, &serve, raw("GET", "/approvals", None, &Value::Null)).status, 404);
    let unknown = raw("POST", "/agents/ghost/runs", None, &run_body("r3"));
    let unknown = send(&tasks, &serve, unknown);
    assert_eq!((unknown.status, unknown.events.len()), (404, 0));
}

/// given two agents with approvals, a writer and a translator, when a resume of the writer’s run is
/// posted to the translator’s route, then it gets 404, the request stays pending and no tool runs;
/// the same resume on the writer’s route runs the writer’s tool
#[test]
fn a_run_resumes_only_on_its_own_route() {
    // Both agents have a tool named publish: a run must never resume with the other's tools.
    let (tasks, written, translated) = (Tasks::default(), Log::default(), Log::default());
    let start = |_| done(AguiStart::new("Publish the article.", String::new()).into());
    let mut options = AguiRouterOptions::new(start, tasks.spawn());
    for (name, log) in [("writer", &written), ("translator", &translated)] {
        let script = [tool_turn(&["publish"]), text_turn(&["Done."])].concat();
        let tools = vec![approval_tool("publish", log)];
        let agent = agent_over(Arc::new(fake_model(script)), name, tools, None);
        options.agents.insert(name.to_owned(), Arc::new(agent));
    }
    let desk = desk_over(&Arc::new(memory_approval_store()), &MovableClock::new(0));
    options.approvals = Some(approvals(desk.clone()));
    let serve = agui_router(options).expect("a router");
    let run = send(&tasks, &serve, run_request("alice", "r1"));
    let request_id = run.interrupts().remove(0);
    let resume = |agent: &str| {
        let resume = resume_request(agent, Some("editor"), "r2", &[approve(&request_id)]);
        send(&tasks, &serve, resume)
    };

    assert_eq!(resume("translator").status, 404);
    let record = tasks.block_on(desk.get(&request_id)).expect("a read");
    assert_eq!(json!(record)["status"], "pending");
    assert!(seen(&written.ran).is_empty() && seen(&translated.ran).is_empty());

    assert!(resume("writer").succeeded());
    assert_eq!(written.ran(), ["publish"]);
    assert!(seen(&translated.ran).is_empty());
}
