// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/core/test/acceptance/text-run.test.ts
//!
//! A text run.

mod support;

use futures::StreamExt;
use futures::executor::block_on;
use lugos_core::{AgentEvent, AgentOptions, Message, StopReason, Usage, UserPart, define_agent};
use serde_json::json;
use std::sync::Arc;
use support::{ScriptedModel, SequentialIds, text_turn};

/// FR-C1: given an agent whose model streams text, when run is iterated, then events arrive as
/// run.started, step.started, text.delta…, usage, run.finished { end } and result.output is the
/// concatenated text
#[test]
fn events_and_result() {
    let model = Arc::new(ScriptedModel::new(vec![text_turn(
        &["Hello", ", ", "world"],
        12,
        3,
    )]));
    let mut options = AgentOptions::default();
    options.name = "greeter".to_owned();
    options.instructions = Some("Greet the user.".to_owned());
    options.ids = Some(Arc::new(SequentialIds::default()));
    let agent = define_agent(model.clone(), options);

    let mut run = agent.run("Hi");
    let events: Vec<AgentEvent> = block_on((&mut run).collect());

    let delta = |text: &str| AgentEvent::TextDelta {
        message_id: "id-2".to_owned(),
        delta: text.to_owned(),
    };
    let usage = Usage {
        input_tokens: 12,
        output_tokens: 3,
        ..Usage::default()
    };
    assert_eq!(
        events,
        [
            AgentEvent::RunStarted {
                run_id: "id-1".to_owned(),
                agent: "greeter".to_owned(),
                model: Some("test:scripted".to_owned()),
            },
            AgentEvent::StepStarted { step: 1 },
            delta("Hello"),
            delta(", "),
            delta("world"),
            AgentEvent::Usage { usage },
            AgentEvent::RunFinished {
                stop_reason: StopReason::End,
                output: Some(json!("Hello, world"))
            },
        ]
    );
    let result = block_on(run.result());
    assert_eq!(result.output, Some(json!("Hello, world")));
    assert_eq!(result.stop_reason, Some(StopReason::End));
    assert_eq!(result.usage, usage);
    let requests = model.requests.lock().expect("the lock is not poisoned");
    assert_eq!(
        requests[0].messages,
        [
            Message::System {
                content: "Greet the user.".to_owned()
            },
            Message::User {
                content: vec![UserPart::Text {
                    text: "Hi".to_owned()
                }]
            },
        ]
    );
}
