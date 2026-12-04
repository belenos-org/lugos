// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/core/test/unit/transition.test.ts
//!
//! `transition` as a run without a store sees it: each save is answered at once, as the shell
//! does, and leaves the command list. The save points are tested through the save port.

mod support;

use lugos_core::machine::{
    Command, LoopInput, RunState, Setup, Start, Transition, initial_run_state, transition as decide,
};
use lugos_core::{
    AgentEvent, Budget, FinishReason, Message, ModelStreamPart, ReportedUsage, SerializableError,
    ToolSpec, UnifiedFinishReason, Usage, UserPart,
};
use serde_json::{Map, json};
use support::shell::kinds;

/// Applies each save at once and drops it from the commands.
fn transition(state: &RunState, input: LoopInput) -> Transition {
    let mut next = decide(state, input);
    let mut commands = Vec::new();
    loop {
        let held = matches!(next.commands.last(), Some(Command::Save(_)));
        commands.extend(
            next.commands
                .into_iter()
                .filter(|command| !matches!(command, Command::Save(_))),
        );
        if !held {
            return Transition {
                state: next.state,
                commands,
            };
        }
        next = decide(&next.state, LoopInput::Saved);
    }
}

fn user() -> Message {
    Message::User {
        content: vec![UserPart::Text {
            text: "Hi".to_owned(),
        }],
    }
}

fn look() -> ToolSpec {
    let mut schema = Map::new();
    schema.insert("type".to_owned(), json!("object"));
    ToolSpec {
        name: "look".to_owned(),
        description: "Looks.".to_owned(),
        input_schema: schema,
    }
}

fn started() -> Transition {
    let mut setup = Setup::new(Budget::new(1));
    setup.tools = vec![look()];
    let state = initial_run_state("a", vec![user()], setup);
    transition(&state, LoopInput::Start(Start::new("r", 7, "m")))
}

fn feed(mut state: RunState, inputs: Vec<LoopInput>) -> Transition {
    let mut commands = Vec::new();
    for input in inputs {
        let next = transition(&state, input);
        state = next.state;
        commands.extend(next.commands);
    }
    Transition { state, commands }
}

fn usage(usage: Usage) -> Command {
    Command::Emit(AgentEvent::Usage { usage })
}

fn run_error(error: SerializableError) -> Command {
    Command::Emit(AgentEvent::RunError { error })
}

/// charges a model call that fails after it was sent, then ends with run.error and ignores later
/// inputs
#[test]
fn charges_a_failed_model_call() {
    // requestByteLength(request) in the reference, for the request of `started`: 204.
    let worst_case = Usage {
        input_tokens: 204,
        output_tokens: 0,
        estimated: true,
        ..Usage::default()
    };
    let from_part = feed(
        started().state,
        vec![LoopInput::ModelPart {
            message_id: "m".to_owned(),
            part: ModelStreamPart::Error {
                error: json!({ "name": "TypeError", "message": "bad" }),
                request_sent: None,
            },
        }],
    );
    let type_error = SerializableError {
        name: "TypeError".to_owned(),
        message: "bad".to_owned(),
        code: None,
    };
    assert_eq!(
        from_part.commands,
        [usage(worst_case), run_error(type_error)]
    );
    assert_eq!(from_part.state.usage, worst_case);

    let error = SerializableError {
        name: "ProviderError".to_owned(),
        message: "down".to_owned(),
        code: Some("503".to_owned()),
    };
    let failed = feed(
        started().state,
        vec![
            LoopInput::Failed {
                error: error.clone(),
                request_sent: true,
            },
            LoopInput::ModelEnded,
        ],
    );
    assert_eq!(
        failed.commands,
        [usage(worst_case), run_error(error.clone())]
    );
    assert_eq!(failed.state.status, lugos_core::machine::Status::Finished);

    // Usage reported before the failure is charged as reported.
    let reported = feed(
        started().state,
        vec![
            LoopInput::ModelPart {
                message_id: "m".to_owned(),
                part: ModelStreamPart::Finish {
                    finish_reason: FinishReason {
                        unified: UnifiedFinishReason::Stop,
                        raw: None,
                    },
                    usage: Some(ReportedUsage {
                        input_tokens: Some(4),
                        output_tokens: Some(2),
                        ..ReportedUsage::default()
                    }),
                },
            },
            LoopInput::Failed {
                error,
                request_sent: true,
            },
        ],
    );
    assert_eq!(kinds(&reported.commands), ["usage", "run.error"]);
    assert_eq!(
        reported.state.usage,
        Usage {
            input_tokens: 4,
            output_tokens: 2,
            ..Usage::default()
        }
    );
}
