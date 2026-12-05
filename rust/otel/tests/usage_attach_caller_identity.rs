// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/otel/test/usage/attach-caller-identity.test.ts
//!
//! Task: attach your agent id and a pseudonymous user id to your traces. This page shows which
//! spans carry them, that lugos's own attributes win, and that without the options no identity is
//! recorded.

mod support;

use futures::executor::block_on;
use lugos_core::{RunOptions, ToolOutput};
use lugos_otel::{Attributes, TraceOptions, traced_agent};
use serde_json::{Value, json};
use std::sync::{Arc, Mutex};
use support::{Recorded, RecordingTracer, agent_with, turn, with};

/// The run's own value: a hashed user id, never a name or an email address.
struct Session {
    user_hash: String,
}

fn answers() -> Vec<Vec<lugos_core::ModelStreamPart>> {
    vec![
        turn(json!([
            { "type": "tool-call", "callId": "c1", "name": "lookup_order", "input": "{}" },
            { "type": "finish", "finishReason": { "unified": "tool-calls" } },
        ])),
        turn(json!([
            { "type": "text-delta", "delta": "It has shipped." },
            { "type": "finish", "finishReason": { "unified": "stop" } },
        ])),
    ]
}

/// Runs one traced support run with the options `identity` sets; returns its spans and the users
/// its tool saw.
fn traced_run(
    identity: impl FnOnce(&mut TraceOptions<Session, RecordingTracer>),
) -> (Vec<Recorded>, Vec<String>) {
    let seen: Arc<Mutex<Vec<String>>> = Arc::default();
    let users = Arc::clone(&seen);
    // The run's context reaches the tools through the traced agent, as through any agent.
    let lookup = with("lookup_order", move |ctx: &lugos_core::ToolContext<Session>| {
        users.lock().expect("unpoisoned").push(ctx.context.user_hash.clone());
        ToolOutput::Value(json!({ "status": "shipped" }))
    });
    let agent =
        agent_with("support", "fake:model", answers(), 4, |options| options.tools = vec![lookup]);
    let tracer = RecordingTracer::default();
    let mut options = TraceOptions::new(tracer.clone());
    identity(&mut options);
    let run = RunOptions::new(Session { user_hash: "u-9f3a".to_owned() });
    block_on(traced_agent(agent, options).run("Where is my order?", run).expect("starts").result());
    let users = seen.lock().expect("unpoisoned").clone();
    (tracer.spans(), users)
}

/// FR-OT7: given tracedAgent with agentId 'agent-7' and runAttributes giving user.hash and
/// gen_ai.agent.name, when a run is traced, then every span has gen_ai.agent.id 'agent-7', the
/// agent span has user.hash 'h1' and keeps lugos's gen_ai.agent.name; a run started without
/// options gets them too; without the options no such attribute exists
#[test]
fn the_agent_id_and_the_run_attributes_are_recorded() {
    let calls: Arc<Mutex<Vec<String>>> = Arc::default();
    let called = Arc::clone(&calls);
    let (spans, seen) = traced_run(|options| {
        options.agent_id = Some("agent-7".to_owned());
        // Called once per run with the run's options. lugos's own attributes overwrite any it
        // repeats.
        options.run_attributes = Some(Arc::new(move |run: &RunOptions<Session>| {
            called.lock().expect("unpoisoned").push(run.context.user_hash.clone());
            let hash = if run.context.user_hash == "u-9f3a" { "h1" } else { "other" };
            let attributes = json!({ "user.hash": hash, "gen_ai.agent.name": "x" });
            attributes.as_object().cloned().unwrap_or_default()
        }));
    });
    assert_eq!(*calls.lock().expect("unpoisoned"), ["u-9f3a"]);
    assert_eq!(seen, ["u-9f3a"]);
    let mut names: Vec<&str> = spans.iter().map(|span| span.name.as_str()).collect();
    names.sort_unstable();
    assert_eq!(
        names,
        ["chat model", "chat model", "execute_tool lookup_order", "invoke_agent support"]
    );
    for span in &spans {
        assert_eq!(span.attr("gen_ai.agent.id"), "agent-7");
        assert_eq!(span.attr("gen_ai.agent.name"), "support");
        let agent_span = span.name == "invoke_agent support";
        // The agent span only.
        assert_eq!(span.attr("user.hash"), if agent_span { json!("h1") } else { Value::Null });
    }

    // Without the options, lugos records no identity of its own.
    let (anonymous, _) = traced_run(|_| {});
    assert_eq!(anonymous.len(), 4);
    for span in &anonymous {
        assert_eq!(
            (span.attr("gen_ai.agent.id"), span.attr("user.hash")),
            (Value::Null, Value::Null)
        );
    }

    // A run started with default options, such as a nightly job, still gets the caller's
    // attributes: run_attributes is called with them.
    let nightly_turn = turn(json!([
        { "type": "text-delta", "delta": "Nothing to report." },
        { "type": "finish", "finishReason": { "unified": "stop" } },
    ]));
    let nightly =
        agent_with::<Option<String>>("nightly", "fake:model", vec![nightly_turn], 1, |_| {});
    let tracer = RecordingTracer::default();
    let mut options = TraceOptions::new(tracer.clone());
    options.run_attributes = Some(Arc::new(|run: &RunOptions<Option<String>>| {
        let hash = run.context.as_deref().unwrap_or("anonymous");
        Attributes::from_iter([("user.hash".to_owned(), json!(hash))])
    }));
    let run = traced_agent(nightly, options).run("Summarise the day.", RunOptions::default());
    block_on(run.expect("the run starts").result());
    assert_eq!(tracer.only("invoke_agent nightly").attr("user.hash"), "anonymous");
}
