// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/core/test/unit/prepare-model.test.ts
//!
//! The `prepare-model` command and the `prepared` input of the pure state machine (M13, ADR 0016,
//! section 2): `transition` stays pure, and an agent without a preparing middleware is unchanged.
//! The reference runs its second half through `defineAgent`; here the test shell drives the same
//! state machine with the same scripted model, tool and middleware answers (M15 T13b; the
//! runtime comes with T15a and T15b).

mod support;

use lugos_core::machine::{
    Command, Consult, Consulted, LoopInput, RunState, Setup, Start, Transition, initial_run_state,
    transition,
};
use lugos_core::{
    AgentEvent, AssistantPart, Budget, Decision, HookName, Message, ModelRequest, PreparedRequest,
    ResponseFormat, StopReason, ToolCall, ToolChoice, ToolPart, ToolResult, ToolResultKind,
    ToolSpec, UserPart,
};
use serde_json::{Map, json};
use support::shell::{Shell, kinds};
use support::{text_turn, tool_turn};

fn system() -> Message {
    Message::System {
        content: "Answer.".to_owned(),
    }
}

fn user(text: &str) -> Message {
    Message::User {
        content: vec![UserPart::Text {
            text: text.to_owned(),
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

fn start() -> LoopInput {
    LoopInput::Start(Start::new("r", 7, "m"))
}

fn proceed() -> LoopInput {
    LoopInput::Decided {
        consult: Consult {
            step: 1,
            hook: Consulted::BeforeModel,
        },
        decision: Decision::Proceed,
        request_id: None,
        effect: None,
    }
}

/// Applies the saves at once, as a run without a store does, and returns every command.
fn settle(state: &RunState, input: LoopInput) -> Transition {
    let mut next = transition(state, input);
    let mut commands = next.commands.clone();
    while matches!(next.commands.last(), Some(Command::Save(_))) {
        next = transition(&next.state, LoopInput::Saved);
        commands.extend(next.commands.iter().cloned());
    }
    Transition {
        state: next.state,
        commands,
    }
}

fn request(messages: Vec<Message>, max_output_tokens: u64) -> ModelRequest {
    let mut request = ModelRequest::default();
    request.messages = messages;
    request.tools = vec![look()];
    request.tool_choice = ToolChoice::Auto;
    request.response_format = ResponseFormat::Text;
    request.max_output_tokens = Some(max_output_tokens);
    request
}

/// FR-CTX3: given an agent whose middleware implements only the four decision hooks, when a run
/// is made, then no prepare-model command is issued, and every request deep-equals the request of
/// the same run at 5fedb32
#[test]
fn decision_hooks_only() {
    let mut setup = Setup::new(Budget::new(1));
    setup.tools = vec![look()];
    setup.hooks = vec![
        HookName::BeforeModel,
        HookName::AfterModel,
        HookName::BeforeTool,
        HookName::AfterTool,
    ];
    let decided = settle(
        &initial_run_state("a", vec![system(), user("Hi")], setup.clone()),
        start(),
    );
    let next = settle(&decided.state, proceed());
    let mut all = decided.commands;
    all.extend(next.commands);
    assert_eq!(
        kinds(&all),
        [
            "save",
            "run.started",
            "consult",
            "save",
            "step.started",
            "call-model"
        ]
    );

    // The run of the reference's `defineAgent`, through the shell: every middleware hook
    // proceeds, `look` returns "seen", the budget is two steps and 100 output tokens.
    setup.budget = Budget::new(2);
    setup.budget.max_output_tokens = Some(100);
    let first = vec![system(), user("Look.")];
    let mut shell = Shell::new(
        initial_run_state("decider", first.clone(), setup),
        vec![
            tool_turn(&[("c1", "look", "{}")]),
            text_turn(&["Done."], 10, 5),
        ],
    );
    shell.run(LoopInput::Start(Start::new("id-1", 0, "test:scripted")));

    // The requests of this run at 5fedb32.
    let reply = Message::Assistant {
        content: vec![AssistantPart::ToolCall(ToolCall {
            call_id: "c1".to_owned(),
            name: "look".to_owned(),
            input: "{}".to_owned(),
        })],
    };
    let results = Message::Tool {
        content: vec![ToolPart::ToolResult(ToolResult {
            call_id: "c1".to_owned(),
            name: "look".to_owned(),
            kind: ToolResultKind::Value,
            output: json!("seen"),
        })],
    };
    let mut second = first.clone();
    second.extend([reply, results]);
    assert_eq!(shell.requests, [request(first, 100), request(second, 95)]);
    assert!(
        !shell
            .commands
            .iter()
            .any(|command| matches!(command, Command::PrepareModel { .. }))
    );
    assert_eq!(
        shell.events.last(),
        Some(&AgentEvent::RunFinished {
            stop_reason: StopReason::End,
            output: Some(json!("Done.")),
        })
    );
}

/// FR-CTX31: given transition() given one state and one prepared input twice, then a state whose
/// agent has a preparing middleware at the start of a step, when it is called, then the two
/// results are deep-equal, and the second issues one prepare-model command and no other command
/// or event
#[test]
fn prepared_input_is_pure() {
    let mut setup = Setup::new(Budget::new(2));
    setup.tools = vec![look()];
    setup.hooks = vec![HookName::BeforeModel];
    setup.prepares = true;
    let preparing = initial_run_state("a", vec![system(), user("Hi")], setup);
    let started = settle(&preparing, start());
    assert_eq!(kinds(&started.commands), ["save", "run.started", "consult"]);

    let at_step = transition(&started.state, proceed());
    assert_eq!(
        at_step.commands,
        [Command::PrepareModel {
            step: 1,
            request: PreparedRequest {
                messages: vec![system(), user("Hi")],
                tools: vec![look()]
            },
        }]
    );
    assert_eq!(at_step.state.step, 0);

    let extra = user("Recall.");
    let input = LoopInput::Prepared {
        request: PreparedRequest {
            messages: vec![system(), extra.clone(), user("Hi")],
            tools: Vec::new(),
        },
    };
    let once = transition(&at_step.state, input.clone());
    let twice = transition(&at_step.state, input);
    assert_eq!(once, twice);
    // The prepared request is sent once the model save point is applied; the state keeps the
    // untransformed transcript.
    let applied = transition(&once.state, LoopInput::Saved);
    let mut sent = ModelRequest::default();
    sent.messages = vec![system(), extra, user("Hi")];
    sent.tool_choice = ToolChoice::Auto;
    sent.response_format = ResponseFormat::Text;
    assert_eq!(
        applied.commands,
        [
            Command::Emit(AgentEvent::StepStarted { step: 1 }),
            Command::CallModel(sent),
        ]
    );
    assert_eq!(applied.state.messages, [system(), user("Hi")]);
}
