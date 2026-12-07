// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! Property cases of the pure state machine, generated with `seeded_random(1414)`: the cases of
//! `transition.test.ts` and `prepare-model.test.ts` (purity, inputs after the end ignored, one
//! terminal event) over random setups, model replies, hook decisions, tool outcomes and saves
//! that fail or are answered lost, with the usage oracle of the reference's
//! `failed-save-usage.test.ts` (M16, FR-FU5).

use lugos_core::machine::{
    Command, Consulted, LoopInput, RunState, Setup, Start, Status, StreamText, initial_run_state,
    transition,
};
use lugos_core::{
    AgentEvent, Budget, Decision, Effect, HookName, Message, ModelStreamPart, PartialUsage, Save,
    SettledOutcome, ToolOutcome, ToolSpec, Usage,
};
use lugos_testing::{SeededRandom, seeded_random};
use serde_json::{Map, json};
use std::collections::VecDeque;

fn spec(name: &str) -> ToolSpec {
    ToolSpec { name: name.to_owned(), description: "Does.".to_owned(), input_schema: Map::new() }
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
    let hooks =
        [HookName::BeforeModel, HookName::AfterModel, HookName::BeforeTool, HookName::AfterTool];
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
        let name = random.pick(&["look", "answer", "nope"]).copied().unwrap_or("look");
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
        0 => Decision::Deny { reason: "no".to_owned() },
        1 => Decision::Guide { feedback: "try".to_owned() },
        2 => Decision::Interrupt { reason: "ask".to_owned() },
        _ => Decision::Proceed,
    }
}

fn outcome(random: &mut SeededRandom) -> ToolOutcome {
    let usage = chance(random).then(|| PartialUsage {
        input_tokens: u64::try_from(random.int(0, 9)).ok(),
        output_tokens: u64::try_from(random.int(0, 9)).ok(),
        ..PartialUsage::default()
    });
    match random.int(0, 4) {
        0 => ToolOutcome::Invalid { issues: vec!["bad".to_owned()], usage },
        1 => ToolOutcome::Approval {
            request_id: "q".to_owned(),
            effect: Effect::Write,
            elicitation: None,
            carry: None,
            usage,
        },
        _ => {
            ToolOutcome::Settled(SettledOutcome::Returned { value: json!(random.int(0, 2)), usage })
        }
    }
}

/// The usage of the `usage` events among `commands`.
fn usage_in<'a>(commands: impl IntoIterator<Item = &'a Command>) -> Vec<Usage> {
    commands
        .into_iter()
        .filter_map(|command| match command {
            Command::Emit(AgentEvent::Usage { usage }) => Some(*usage),
            _ => None,
        })
        .collect()
}

/// One generated execution: its final state, its events, and the usage held behind a save
/// answered lost, which the execution that continues from the record charges.
struct Execution {
    state: RunState,
    events: Vec<AgentEvent>,
    lost: Vec<Usage>,
    /// How a save that held usage was answered, if one failed or was lost.
    held: Option<&'static str>,
}

/// Feeds `input` twice from the same state: the two transitions must be equal.
fn feed(state: &RunState, input: LoopInput) -> (RunState, Vec<Command>) {
    let once = transition(state, input.clone());
    let twice = transition(state, input);
    assert_eq!(once, twice, "transition is pure");
    (once.state, once.commands)
}

/// What the shell does next: feed a fact, or answer a command.
enum Work {
    Fact(LoopInput),
    Do(Command),
}

/// Runs one generated case through a shell that answers each command at random. As the runtime
/// does, a fact's commands run before the next fact is fed, so a save is answered before the
/// machine hears anything else.
fn run_case(random: &mut SeededRandom) -> Execution {
    let mut state = initial_run_state(
        "a",
        vec![Message::System { content: "Answer.".to_owned() }],
        setup(random),
    );
    let mut work = VecDeque::from([Work::Fact(LoopInput::Start(Start::new("r", 0, "m")))]);
    let mut events = Vec::new();
    let mut lost = Vec::new();
    let mut held = None;
    let mut ids = 0;
    for _ in 0..2000 {
        let command = match work.pop_front() {
            None => break,
            Some(Work::Do(command)) => command,
            Some(Work::Fact(input)) => {
                let (next_state, commands) = feed(&state, input);
                state = next_state;
                for command in commands.into_iter().rev() {
                    work.push_front(Work::Do(command));
                }
                continue;
            }
        };
        let facts = match command {
            Command::Emit(event) => {
                events.push(event);
                Vec::new()
            }
            // A settle save, which may hold a tool's usage, fails more often than the others.
            Command::Save(save) => {
                let odds = if matches!(save, Save::Settle { .. }) { 2 } else { 19 };
                let holding = usage_in(&state.after);
                let (answer, code) = match random.int(0, odds) {
                    0 => (LoopInput::LeaseLost, "lease_lost"),
                    1 => (
                        LoopInput::StoreFailed { message: "disk full".to_owned() },
                        "run_store_failed",
                    ),
                    _ => (LoopInput::Saved, ""),
                };
                if !code.is_empty() && !holding.is_empty() {
                    held = Some(code);
                }
                if code == "lease_lost" {
                    lost = holding;
                }
                vec![answer]
            }
            Command::Consult(consult) => {
                ids += 1;
                let effect =
                    matches!(consult.hook, Consulted::BeforeTool { .. }).then_some(Effect::Write);
                vec![LoopInput::Decided {
                    consult,
                    decision: decision(random),
                    request_id: Some(format!("q{ids}")),
                    effect,
                }]
            }
            Command::PrepareModel { request, .. } => vec![LoopInput::Prepared { request }],
            Command::CallModel(_) => {
                let mut fed: Vec<LoopInput> = turn(random)
                    .into_iter()
                    .map(|part| LoopInput::ModelPart { message_id: "m".to_owned(), part })
                    .collect();
                fed.push(LoopInput::ModelEnded);
                fed
            }
            Command::RunTools { calls, .. } => calls
                .into_iter()
                .map(|call| {
                    // A durable run saves the begin of a checked call before it runs it.
                    if call.begun.is_none() && random.int(0, 2) > 0 {
                        return LoopInput::ToolChecked { call };
                    }
                    LoopInput::ToolSettled {
                        index: call.index,
                        outcome: outcome(random),
                        begun: call.begun,
                    }
                })
                .collect(),
            Command::CheckOutput { value } => vec![LoopInput::OutputChecked {
                value: value.clone(),
                parsed: value,
                issues: Vec::new(),
            }],
            Command::LoadConversation { .. } => vec![LoopInput::Loaded { exchanges: Vec::new() }],
            Command::AppendConversation { output, exchange, .. } => {
                vec![LoopInput::Appended { output, parsed: exchange.output }]
            }
        };
        for fact in facts.into_iter().rev() {
            work.push_front(Work::Fact(fact));
        }
    }
    Execution { state, events, lost, held }
}

fn terminal(event: &AgentEvent) -> bool {
    matches!(event, AgentEvent::RunFinished { .. } | AgentEvent::RunError { .. })
}

/// FR-FU5: given 200 runs generated with seeded_random(1414) over random setups, replies,
/// decisions, tool outcomes that report usage, and saves that fail or are answered lost, when the
/// state machine runs each, then every transition is pure, each run ends with exactly one terminal
/// event, run.started comes first, once finished an input other than a save's answer changes
/// nothing, and its usage events sum to every charge of its usage, a failed save's included,
/// except the usage held behind a save answered lost
#[test]
fn generated_runs() {
    let mut random = seeded_random(1414);
    let mut all_ends = std::collections::BTreeSet::new();
    let mut all_held = std::collections::BTreeSet::new();
    for case in 0..200 {
        let Execution { state, events, lost, held } = run_case(&mut random);
        all_held.extend(held);
        assert_eq!(state.status, Status::Finished, "case {case}: the run ends");
        assert!(
            matches!(events.first(), Some(AgentEvent::RunStarted { .. })),
            "case {case}: run.started first"
        );
        let ends: Vec<usize> = (0..events.len()).filter(|&at| terminal(&events[at])).collect();
        assert_eq!(ends.len(), 1, "case {case}: one terminal event in {events:?}");
        let reported = events.iter().filter_map(|event| match event {
            AgentEvent::Usage { usage } => Some(*usage),
            _ => None,
        });
        let charged = reported.chain(lost).fold(Usage::default(), |sum, usage| sum.add(&usage));
        assert_eq!(charged, state.usage, "case {case}: the usage events in {events:?}");
        if let Some(AgentEvent::RunError { error }) = events.last() {
            all_ends.insert(error.code.clone().unwrap_or_default());
        }
        for late in [
            LoopInput::ModelEnded,
            LoopInput::Aborted,
            LoopInput::ModelAborted,
            LoopInput::Start(Start::new("r", 0, "m")),
        ] {
            let after = transition(&state, late);
            assert!(after.commands.is_empty(), "case {case}: an input after the end");
            assert_eq!(after.state, state, "case {case}: an input after the end");
        }
    }
    // Some generated runs end on a failed or lost save that held usage.
    for code in ["lease_lost", "run_store_failed"] {
        assert!(all_ends.contains(code), "a generated run ends with {code}: {all_ends:?}");
        assert!(all_held.contains(code), "a save that held usage ends a run with {code}");
    }
}
