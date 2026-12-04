// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! Property cases of the pure state machine, generated with `seeded_random(1414)`: the cases of
//! `transition.test.ts` and `prepare-model.test.ts` (purity, inputs after the end ignored, one
//! terminal event) over random setups, model replies, hook decisions and tool outcomes.

use lugos_core::machine::{
    Command, Consulted, LoopInput, RunState, Setup, Start, Status, StreamText, initial_run_state,
    transition,
};
use lugos_core::{
    AgentEvent, Budget, Decision, Effect, HookName, Message, ModelStreamPart, SettledOutcome,
    ToolOutcome, ToolSpec,
};
use lugos_testing::{SeededRandom, seeded_random};
use serde_json::{Map, json};
use std::collections::VecDeque;

fn spec(name: &str) -> ToolSpec {
    ToolSpec {
        name: name.to_owned(),
        description: "Does.".to_owned(),
        input_schema: Map::new(),
    }
}

fn chance(random: &mut SeededRandom) -> bool {
    random.next_float() < 0.5
}

fn setup(random: &mut SeededRandom) -> Setup {
    let mut setup = Setup::new(Budget::new(u64::try_from(random.int(1, 4)).unwrap_or(1)));
    setup.tools = vec![spec("look"), spec("answer")];
    if chance(random) {
        setup.budget.max_output_tokens = Some(u64::try_from(random.int(1, 30)).unwrap_or(1));
    }
    let hooks = [
        HookName::BeforeModel,
        HookName::AfterModel,
        HookName::BeforeTool,
        HookName::AfterTool,
    ];
    setup.hooks = hooks.into_iter().filter(|_| chance(random)).collect();
    setup.prepares = chance(random);
    setup.stream_text = *random
        .pick(&[StreamText::Live, StreamText::Held, StreamText::None])
        .unwrap_or(&StreamText::Live);
    if random.int(0, 3) == 0 {
        setup.end_on = Some("answer".to_owned());
    }
    setup
}

fn turn(random: &mut SeededRandom) -> Vec<ModelStreamPart> {
    let mut parts = Vec::new();
    for at in 0..random.int(0, 3) {
        let name = random
            .pick(&["look", "answer", "nope"])
            .copied()
            .unwrap_or("look");
        let input = if random.int(0, 5) == 0 { "x" } else { "{}" };
        parts.push(json!({ "type": "tool-call", "callId": format!("c{at}"), "name": name, "input": input }));
    }
    if chance(random) {
        parts.push(json!({ "type": "text-delta", "delta": "Hi" }));
    }
    let reasons = ["stop", "tool-calls", "length", "other"];
    let unified = random.pick(&reasons).copied().unwrap_or("stop");
    match random.int(0, 9) {
        0 => {}
        1 => parts.push(json!({ "type": "error", "error": { "name": "E", "message": "down" } })),
        _ => parts.push(json!({
            "type": "finish",
            "finishReason": { "unified": unified },
            "usage": { "inputTokens": random.int(0, 9), "outputTokens": random.int(0, 9) },
        })),
    }
    serde_json::from_value(json!(parts)).unwrap_or_default()
}

fn decision(random: &mut SeededRandom) -> Decision {
    match random.int(0, 5) {
        0 => Decision::Deny {
            reason: "no".to_owned(),
        },
        1 => Decision::Guide {
            feedback: "try".to_owned(),
        },
        2 => Decision::Interrupt {
            reason: "ask".to_owned(),
        },
        _ => Decision::Proceed,
    }
}

fn outcome(random: &mut SeededRandom) -> ToolOutcome {
    match random.int(0, 4) {
        0 => ToolOutcome::Invalid {
            issues: vec!["bad".to_owned()],
            usage: None,
        },
        1 => ToolOutcome::Approval {
            request_id: "q".to_owned(),
            effect: Effect::Write,
            elicitation: None,
            carry: None,
            usage: None,
        },
        _ => ToolOutcome::Settled(SettledOutcome::Returned {
            value: json!(random.int(0, 2)),
            usage: None,
        }),
    }
}

/// Feeds `input` twice from the same state: the two transitions must be equal.
fn feed(state: &RunState, input: LoopInput) -> (RunState, Vec<Command>) {
    let once = transition(state, input.clone());
    let twice = transition(state, input);
    assert_eq!(once, twice, "transition is pure");
    (once.state, once.commands)
}

/// Runs one generated case through a shell that answers each command at random.
fn run_case(random: &mut SeededRandom) -> (RunState, Vec<AgentEvent>) {
    let mut state = initial_run_state(
        "a",
        vec![Message::System {
            content: "Answer.".to_owned(),
        }],
        setup(random),
    );
    let mut queue: VecDeque<Command> = VecDeque::new();
    let mut events = Vec::new();
    let mut input = Some(LoopInput::Start(Start::new("r", 0, "m")));
    let mut ids = 0;
    for _ in 0..400 {
        if let Some(next) = input.take() {
            let (next_state, commands) = feed(&state, next);
            state = next_state;
            for command in commands.into_iter().rev() {
                queue.push_front(command);
            }
        }
        let Some(command) = queue.pop_front() else {
            break;
        };
        input = match command {
            Command::Emit(event) => {
                events.push(event);
                None
            }
            Command::Save(_) => Some(LoopInput::Saved),
            Command::Consult(consult) => {
                ids += 1;
                let effect =
                    matches!(consult.hook, Consulted::BeforeTool { .. }).then_some(Effect::Write);
                Some(LoopInput::Decided {
                    consult,
                    decision: decision(random),
                    request_id: Some(format!("q{ids}")),
                    effect,
                })
            }
            Command::PrepareModel { request, .. } => Some(LoopInput::Prepared { request }),
            Command::CallModel(_) => {
                let mut fed = Vec::new();
                for part in turn(random) {
                    fed.push(LoopInput::ModelPart {
                        message_id: "m".to_owned(),
                        part,
                    });
                }
                fed.push(LoopInput::ModelEnded);
                for part in fed {
                    let (next_state, commands) = feed(&state, part);
                    state = next_state;
                    queue.extend(commands);
                }
                None
            }
            Command::RunTools { calls, .. } => {
                for call in calls {
                    let settled = LoopInput::ToolSettled {
                        index: call.index,
                        outcome: outcome(random),
                        begun: call.begun,
                    };
                    let (next_state, commands) = feed(&state, settled);
                    state = next_state;
                    queue.extend(commands);
                }
                None
            }
            Command::CheckOutput { value } => Some(LoopInput::OutputChecked {
                value: value.clone(),
                parsed: value,
                issues: Vec::new(),
            }),
            Command::LoadConversation { .. } => Some(LoopInput::Loaded {
                exchanges: Vec::new(),
            }),
            Command::AppendConversation {
                output, exchange, ..
            } => Some(LoopInput::Appended {
                output,
                parsed: exchange.output,
            }),
        };
    }
    (state, events)
}

fn terminal(event: &AgentEvent) -> bool {
    matches!(
        event,
        AgentEvent::RunFinished { .. } | AgentEvent::RunError { .. }
    )
}

/// Given 200 runs generated with seeded_random(1414) over random setups, replies, decisions and
/// tool outcomes, when the state machine runs each, then every transition is pure, each run ends
/// with exactly one terminal event, run.started comes first, and once finished an input other
/// than a save's answer changes nothing
#[test]
fn generated_runs() {
    let mut random = seeded_random(1414);
    for case in 0..200 {
        let (state, events) = run_case(&mut random);
        assert_eq!(state.status, Status::Finished, "case {case}: the run ends");
        assert!(
            matches!(events.first(), Some(AgentEvent::RunStarted { .. })),
            "case {case}: run.started first"
        );
        let ends: Vec<usize> = (0..events.len())
            .filter(|&at| terminal(&events[at]))
            .collect();
        assert_eq!(
            ends.len(),
            1,
            "case {case}: one terminal event in {events:?}"
        );
        for late in [
            LoopInput::ModelEnded,
            LoopInput::Aborted,
            LoopInput::ModelAborted,
            LoopInput::Start(Start::new("r", 0, "m")),
        ] {
            let after = transition(&state, late);
            assert!(
                after.commands.is_empty(),
                "case {case}: an input after the end"
            );
            assert_eq!(after.state, state, "case {case}: an input after the end");
        }
    }
}
