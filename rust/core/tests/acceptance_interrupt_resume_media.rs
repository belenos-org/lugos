// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! It will port the entry M20 added to packages/core/test/acceptance/interrupt-resume.test.ts at
//! M21's pin move (ADR 0026 §7).
//!
//! Resuming a run whose input and tool content hold media parts (M20, ADR 0025 §8).

mod support;

use futures::executor::block_on;
use futures::{FutureExt, StreamExt};
use lugos_core::{
    AgentEvent, ApprovalAnswer, Approvals, Budget, Effect, ImagePart, Message, RunOptions,
    SerializedRunState, StopReason, ToolOutput, ToolPart, ToolResultKind, UserPart, define_agent,
    tool_content,
};
use serde_json::json;
use std::sync::Arc;
use support::save_port::save_port;
use support::{ScriptedModel, TestTool, settings, text, tool, tool_turn};

fn returning(name: &str, output: ToolOutput) -> TestTool {
    tool(name, move |_, _| futures::future::ready(Ok(output.clone())).boxed())
}

fn durable() -> RunOptions {
    let mut options = RunOptions::default();
    options.durable = Some(Arc::new(save_port()));
    options
}

/// FR-MED14: given a durable run with an inline image in its input and tool content, interrupted
/// for approval, when its state is serialized, round-tripped through JSON and resumed, then the
/// state is version 1 and the resumed request holds both byte-equal
#[test]
fn interrupt_and_resume_with_media() {
    let png = UserPart::Image(ImagePart {
        media_type: "image/png".to_owned(),
        data: Some("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==".to_owned()),
        url: None,
    });
    let mut send = returning("send", ToolOutput::Value(json!("sent")));
    (send.effect, send.needs_approval) = (Effect::External, true);
    let snap = returning("snap", tool_content(vec![png.clone()], json!("shot")));
    let turns = vec![tool_turn(&[("c1", "snap", "{}"), ("c2", "send", "{}")]), text(&["done"])];
    let model = Arc::new(ScriptedModel::new(turns));
    let mut options = settings::<()>("a");
    options.tools = vec![snap.arc(), send.arc()];
    let agent = define_agent(model.clone(), Budget::new(2), options).expect("agent");
    let input = vec![UserPart::Text { text: "Send the chart".to_owned() }, png.clone()];
    let first: Vec<AgentEvent> =
        block_on(agent.run(input.clone(), durable()).expect("run").collect());
    let Some(AgentEvent::Interrupt { state, .. }) =
        first.iter().find(|event| matches!(event, AgentEvent::Interrupt { .. }))
    else {
        panic!("the run did not interrupt")
    };

    let text = serde_json::to_string(state).expect("JSON");
    let state: SerializedRunState = serde_json::from_str(&text).expect("a state");
    assert_eq!(state.version, 1);
    let approvals: Approvals = [(
        state.approvals[0].request_id.clone(),
        ApprovalAnswer::Approved { input: None, content: None },
    )]
    .into();
    let resumed = agent.resume(&state, approvals, durable()).expect("the run resumes");
    assert_eq!(block_on(resumed.result()).stop_reason, Some(StopReason::End));

    let messages = model.sent()[1].messages.to_vec();
    let user = messages.iter().find_map(|message| match message {
        Message::User { content } => Some(content.clone()),
        _ => None,
    });
    assert_eq!(json_text(&user), json_text(&Some(input)));
    let snap = messages.iter().find_map(|message| match message {
        Message::Tool { content } => match content.first() {
            Some(ToolPart::ToolResult(result)) => Some(result.clone()),
            _ => None,
        },
        _ => None,
    });
    let snap = snap.expect("the snap result");
    assert_eq!(json_text(&snap.content), json_text(&Some(vec![png])));
    assert_eq!((snap.kind, snap.output), (ToolResultKind::Content, json!("shot")));
}

/// A value's JSON text: the reference compares `JSON.stringify` outputs, byte for byte.
fn json_text<T: serde::Serialize>(value: &T) -> String {
    serde_json::to_string(value).expect("JSON")
}
