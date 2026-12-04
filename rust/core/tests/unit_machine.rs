// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! The pure state machine's paths, through the test shell: tool batches, every hook decision,
//! interrupts and resumes, elicitations, unknown outcomes and the journal, structured answers,
//! conversations, budgets, aborts, failed saves, recoveries and prepared requests. The expected
//! events are those the reference's `transition()` gives for the same scenarios through the same
//! shell (M15 T13b, decisions).

mod support;

use lugos_core::machine::{
    LoopInput, Recovering, RunState, RunnableToolCall, Setup, Start, StreamText, initial_run_state,
    restore_run_state,
};
use lugos_core::{
    AgentEvent, Approvals, Budget, CheckpointPoint, ConversationExchange, Decision, Effect,
    Elicitation, HookName, JournalEntry, Message, ModelStreamPart, PartialUsage, ResponseFormat,
    RunConversation, SerializableError, SerializedRunState, SettledOutcome, ToolErrorCode,
    ToolOutcome, ToolSpec,
};
use serde_json::{Map, Value, json};
use std::cell::RefCell;
use std::rc::Rc;
use support::shell::Shell;
use support::{text_turn, tool_turn};

fn user(text: &str) -> Message {
    serde_json::from_value(json!({ "role": "user", "content": [{ "type": "text", "text": text }] }))
        .expect("a user message")
}

fn system() -> Message {
    serde_json::from_value(json!({ "role": "system", "content": "Answer." }))
        .expect("a system message")
}

fn spec(name: &str) -> ToolSpec {
    let mut schema = Map::new();
    schema.insert("type".to_owned(), json!("object"));
    ToolSpec {
        name: name.to_owned(),
        description: "Does.".to_owned(),
        input_schema: schema,
    }
}

fn parts(parts: Value) -> Vec<ModelStreamPart> {
    serde_json::from_value(parts).expect("stream parts")
}

fn setup() -> Setup {
    let mut setup = Setup::new(Budget::new(3));
    setup.tools = vec![spec("look")];
    setup
}

fn with(change: impl FnOnce(&mut Setup)) -> Setup {
    let mut setup = setup();
    change(&mut setup);
    setup
}

fn state(setup: Setup) -> RunState {
    initial_run_state("a", vec![user("Hi")], setup)
}

fn start() -> Start {
    Start::new("r", 7, "m")
}

fn run(shell: &mut Shell, start: Start) {
    shell.run(LoopInput::Start(start));
}

fn settled(call: &RunnableToolCall, outcome: ToolOutcome) -> LoopInput {
    LoopInput::ToolSettled {
        index: call.index,
        outcome,
        begun: call.begun.clone(),
    }
}

fn returned(value: Value) -> ToolOutcome {
    ToolOutcome::Settled(SettledOutcome::Returned { value, usage: None })
}

fn approvals(answers: Value) -> Approvals {
    serde_json::from_value(answers).expect("approvals")
}

fn resumed(answers: Value) -> Start {
    let mut start = start();
    start.approvals = Some(approvals(answers));
    start
}

fn interrupt_state(shell: &Shell) -> SerializedRunState {
    shell
        .events
        .iter()
        .find_map(|event| match event {
            AgentEvent::Interrupt { state, .. } => Some(state.as_ref().clone()),
            _ => None,
        })
        .expect("an interrupt")
}

fn by_index(decisions: Vec<Decision>) -> Box<dyn FnMut(&lugos_core::machine::Consult) -> Decision> {
    Box::new(move |consult| match &consult.hook {
        lugos_core::machine::Consulted::BeforeTool { index, .. }
        | lugos_core::machine::Consulted::AfterTool { index, .. } => {
            decisions.get(*index).cloned().unwrap_or(Decision::Proceed)
        }
        _ => Decision::Proceed,
    })
}

fn in_order(decisions: Vec<Decision>) -> Box<dyn FnMut(&lugos_core::machine::Consult) -> Decision> {
    let mut decisions = decisions.into_iter();
    Box::new(move |_| decisions.next().unwrap_or(Decision::Proceed))
}

fn deny(reason: &str) -> Decision {
    Decision::Deny {
        reason: reason.to_owned(),
    }
}

fn guide(feedback: &str) -> Decision {
    Decision::Guide {
        feedback: feedback.to_owned(),
    }
}

fn interrupt(reason: &str) -> Decision {
    Decision::Interrupt {
        reason: reason.to_owned(),
    }
}

fn recovering(point: CheckpointPoint, message_id: &str) -> Start {
    let mut start = start();
    start.recovering = Some(Recovering {
        point,
        message_id: message_id.to_owned(),
    });
    start
}

/// Every scenario, by name, with what the comparison reads: the events, the final status and,
/// for some, the model requests, the appended exchanges or the tool calls the shell ran.
fn scenarios() -> Vec<(&'static str, Value)> {
    let mut out = Vec::new();
    let mut record = |name: &'static str, shell: &Shell, extra: Value| {
        let status = format!("{:?}", shell.state.status).to_lowercase();
        let mut entry = json!({ "events": shell.events, "status": status });
        if let (Value::Object(entry), Value::Object(extra)) = (&mut entry, extra) {
            entry.extend(extra);
        }
        out.push((name, entry));
    };
    let calls_seen = || Rc::new(RefCell::new(Vec::<Value>::new()));
    let call_json = |call: &RunnableToolCall| {
        let mut value = json!({
            "index": call.index,
            "key": call.key,
            "callId": call.call_id,
            "name": call.name,
            "input": call.input,
        });
        if call.approved {
            value["approved"] = json!(true);
        }
        if let Some(answer) = &call.answer {
            value["answer"] = answer.clone();
        }
        if let Some(carry) = &call.carry {
            value["carry"] = carry.clone();
        }
        if let Some(attempt) = &call.attempt {
            value["attempt"] = json!(attempt);
        }
        if call.unknown {
            value["unknown"] = json!(true);
        }
        if let Some(begun) = &call.begun {
            value["begun"] = json!(begun);
        }
        value
    };

    // A batch without hooks: an unknown tool, invalid JSON and a valid call, then a text answer.
    let mut s = Shell::new(
        state(setup()),
        vec![
            tool_turn(&[
                ("c1", "look", "{}"),
                ("c2", "nope", "{}"),
                ("c3", "look", "x"),
            ]),
            text_turn(&["Done."], 10, 5),
        ],
    );
    run(&mut s, start());
    record("tools", &s, json!({ "requests": s.requests }));

    // `before_tool` deny, guide and interrupt; then a resume approving the interrupt with an edit.
    let hooked = || with(|setup| setup.hooks = vec![HookName::BeforeTool]);
    let mut s = Shell::new(
        state(hooked()),
        vec![tool_turn(&[
            ("c1", "look", "{}"),
            ("c2", "look", "{}"),
            ("c3", "look", "{}"),
        ])],
    );
    s.decide = by_index(vec![deny("no"), guide("try"), interrupt("ask")]);
    run(&mut s, start());
    record("before-tool", &s, json!({}));
    let saved = interrupt_state(&s);
    let mut r = Shell::new(
        restore_run_state("a", &saved, hooked()),
        vec![text_turn(&["Done."], 10, 5)],
    );
    run(
        &mut r,
        resumed(json!({ "id-2": { "answer": "approved", "input": { "x": 1 } } })),
    );
    record("before-tool-resumed", &r, json!({}));
    let mut d = Shell::new(
        restore_run_state("a", &saved, hooked()),
        vec![text_turn(&["Done."], 10, 5)],
    );
    run(
        &mut d,
        resumed(json!({ "id-2": { "answer": "denied", "reason": "nope" } })),
    );
    record("before-tool-denied", &d, json!({}));

    // `after_tool` guide and deny; then an `after_tool` interrupt, which fails the run.
    let hooked = || with(|setup| setup.hooks = vec![HookName::AfterTool]);
    let mut s = Shell::new(
        state(hooked()),
        vec![
            tool_turn(&[("c1", "look", "{}"), ("c2", "look", "{}")]),
            text_turn(&["Done."], 10, 5),
        ],
    );
    s.decide = by_index(vec![guide("g"), deny("d")]);
    run(&mut s, start());
    record("after-tool", &s, json!({}));
    let mut i = Shell::new(state(hooked()), vec![tool_turn(&[("c1", "look", "{}")])]);
    i.decide = Box::new(|_| interrupt("x"));
    run(&mut i, start());
    record("after-tool-interrupt", &i, json!({}));

    // `before_model` guide then deny; an interrupt resumed approved, and denied.
    let hooked = || with(|setup| setup.hooks = vec![HookName::BeforeModel]);
    let mut s = Shell::new(state(hooked()), vec![tool_turn(&[("c1", "look", "{}")])]);
    s.decide = in_order(vec![guide("hint"), deny("stop")]);
    run(&mut s, start());
    record("before-model", &s, json!({ "requests": s.requests }));
    let mut i = Shell::new(state(hooked()), Vec::new());
    i.decide = Box::new(|_| interrupt("pay?"));
    run(&mut i, start());
    record("before-model-interrupt", &i, json!({}));
    let saved = interrupt_state(&i);
    let mut a = Shell::new(
        restore_run_state("a", &saved, hooked()),
        vec![text_turn(&["Paid."], 10, 5)],
    );
    run(&mut a, resumed(json!({ "id-1": { "answer": "approved" } })));
    record("before-model-approved", &a, json!({}));
    let mut d = Shell::new(restore_run_state("a", &saved, hooked()), Vec::new());
    run(&mut d, resumed(json!({})));
    record("before-model-denied", &d, json!({}));

    // `after_model` with held text: proceed, then guide and deny.
    let mut s = Shell::new(
        state(with(|setup| {
            setup.hooks = vec![HookName::AfterModel];
            setup.stream_text = StreamText::Held;
        })),
        vec![text_turn(&["a", "b"], 10, 5)],
    );
    run(&mut s, start());
    record("after-model-held", &s, json!({}));
    let mut g = Shell::new(
        state(with(|setup| setup.hooks = vec![HookName::AfterModel])),
        vec![text_turn(&["a"], 10, 5), text_turn(&["b"], 10, 5)],
    );
    g.decide = in_order(vec![guide("again"), deny("no")]);
    run(&mut g, start());
    record("after-model-guide", &g, json!({}));

    // The end tool ends the run; a reply without a tool call fails in tool-only answer mode.
    let ending = || {
        with(|setup| {
            setup.tools = vec![spec("look"), spec("answer")];
            setup.end_on = Some("answer".to_owned());
            setup.stream_text = StreamText::None;
        })
    };
    let mut s = Shell::new(
        state(ending()),
        vec![tool_turn(&[("c1", "answer", "{}"), ("c2", "look", "{}")])],
    );
    s.tool = Box::new(|call| {
        settled(
            call,
            returned(if call.name == "answer" {
                json!({ "ok": true })
            } else {
                json!("seen")
            }),
        )
    });
    run(&mut s, start());
    record("end-tool", &s, json!({}));
    let mut m = Shell::new(state(ending()), vec![text_turn(&["Hi"], 10, 5)]);
    run(&mut m, start());
    record("end-tool-missing", &m, json!({}));

    // A structured answer: valid, with issues, not JSON.
    let json_format = || {
        with(|setup| {
            let mut schema = Map::new();
            schema.insert("type".to_owned(), json!("object"));
            setup.format = ResponseFormat::Json { schema };
        })
    };
    let mut v = Shell::new(state(json_format()), vec![text_turn(&["{\"a\":1}"], 10, 5)]);
    run(&mut v, start());
    record("json-valid", &v, json!({}));
    let mut i = Shell::new(state(json_format()), vec![text_turn(&["{\"a\":1}"], 10, 5)]);
    i.check = Box::new(|_| vec!["bad".to_owned(), "worse".to_owned()]);
    run(&mut i, start());
    record("json-issues", &i, json!({}));
    let mut n = Shell::new(state(json_format()), vec![text_turn(&["nope"], 10, 5)]);
    run(&mut n, start());
    record("json-invalid", &n, json!({}));

    // A conversation run: history loaded before the input, the exchange appended.
    let mut conversing = initial_run_state("a", vec![system(), user("Hi")], setup());
    conversing.conversation = Some(RunConversation {
        id: "c".to_owned(),
        input: "Hi".to_owned(),
    });
    let mut s = Shell::new(conversing, vec![text_turn(&["Done."], 10, 5)]);
    s.history = vec![
        ConversationExchange {
            run_id: "r0".to_owned(),
            input: "Before".to_owned(),
            output: json!({ "n": 1 }),
        },
        ConversationExchange {
            run_id: "r1".to_owned(),
            input: "Then".to_owned(),
            output: json!("text"),
        },
    ];
    run(&mut s, start());
    record(
        "conversation",
        &s,
        json!({ "requests": s.requests, "appended": s.appended }),
    );

    // Budgets: input tokens, output tokens, steps.
    let mut a = Shell::new(
        state(with(|setup| setup.budget.max_input_tokens = Some(10))),
        Vec::new(),
    );
    run(&mut a, start());
    record("budget-input", &a, json!({}));
    let mut b = Shell::new(
        state(with(|setup| setup.budget.max_output_tokens = Some(5))),
        vec![tool_turn(&[("c1", "look", "{}")])],
    );
    run(&mut b, start());
    record("budget-output", &b, json!({ "requests": b.requests }));
    let mut c = Shell::new(
        state(with(|setup| setup.budget.max_steps = 1)),
        vec![tool_turn(&[("c1", "look", "{}")])],
    );
    run(&mut c, start());
    record("max-steps", &c, json!({}));

    // Incomplete replies.
    let mut a = Shell::new(
        state(setup()),
        vec![parts(json!([{ "type": "text-delta", "delta": "x" }]))],
    );
    run(&mut a, start());
    record("no-finish", &a, json!({}));
    let mut b = Shell::new(
        state(setup()),
        vec![parts(json!([{
            "type": "finish",
            "finishReason": { "unified": "length" },
            "usage": { "inputTokens": 1 },
        }]))],
    );
    run(&mut b, start());
    record("length", &b, json!({}));

    // Aborts.
    let mut a = Shell::new(state(setup()), Vec::new());
    let mut aborted = start();
    aborted.aborted = true;
    run(&mut a, aborted);
    record("start-aborted", &a, json!({}));
    let mut b = Shell::new(state(setup()), Vec::new());
    b.step(LoopInput::Start(start()), |kind| kind == "call-model");
    b.run(LoopInput::ModelPart {
        message_id: "m".to_owned(),
        part: parts(json!([{ "type": "text-delta", "delta": "x" }])).remove(0),
    });
    b.run(LoopInput::ModelAborted);
    record("model-aborted", &b, json!({}));
    let mut c = Shell::new(
        state(with(|setup| setup.hooks = vec![HookName::BeforeModel])),
        Vec::new(),
    );
    c.step(LoopInput::Start(start()), |_| true);
    c.step(LoopInput::Saved, |_| true);
    c.run(LoopInput::Aborted);
    record("aborted", &c, json!({}));

    // The store fails or the lease is lost while a save is in flight.
    let mut a = Shell::new(state(setup()), Vec::new());
    a.step(LoopInput::Start(start()), |_| true);
    a.run(LoopInput::LeaseLost);
    record("lease-lost", &a, json!({}));
    let mut b = Shell::new(state(setup()), Vec::new());
    b.step(LoopInput::Start(start()), |_| true);
    b.step(LoopInput::Saved, |_| true);
    b.run(LoopInput::StoreFailed {
        message: "disk full".to_owned(),
    });
    record("store-failed", &b, json!({}));

    // A tool asks the user; the resume answers, and the call runs again with the answer.
    let mut s = Shell::new(state(setup()), vec![tool_turn(&[("c1", "look", "{}")])]);
    s.tool = Box::new(|call| {
        let mut schema = Map::new();
        schema.insert("type".to_owned(), json!("object"));
        settled(
            call,
            ToolOutcome::Approval {
                request_id: "q1".to_owned(),
                effect: Effect::External,
                elicitation: Some(Elicitation {
                    message: "Which?".to_owned(),
                    requested_schema: schema,
                }),
                carry: Some(json!({ "k": 1 })),
                usage: None,
            },
        )
    });
    run(&mut s, start());
    record("elicitation", &s, json!({}));
    let saved = interrupt_state(&s);
    let mut r = Shell::new(
        restore_run_state("a", &saved, setup()),
        vec![text_turn(&["Done."], 10, 5)],
    );
    let seen = calls_seen();
    let into = Rc::clone(&seen);
    r.tool = Box::new(move |call| {
        into.borrow_mut().push(call_json(call));
        let usage = PartialUsage {
            input_tokens: Some(3),
            ..PartialUsage::default()
        };
        settled(
            call,
            ToolOutcome::Settled(SettledOutcome::Returned {
                value: json!("done"),
                usage: Some(usage),
            }),
        )
    });
    run(
        &mut r,
        resumed(json!({ "q1": { "answer": "approved", "content": { "pick": 2 } } })),
    );
    record(
        "elicitation-resumed",
        &r,
        json!({ "calls": *seen.borrow() }),
    );

    // Unknown outcomes: a begun call reruns when idempotent, else asks a human; a denied retry.
    let journaled = |entry: JournalEntry| {
        let mut journaled = state(setup());
        journaled.journal = vec![entry];
        journaled
    };
    let begun = || JournalEntry {
        key: "r:1:0".to_owned(),
        attempt: None,
        outcome: None,
    };
    let mut s = Shell::new(journaled(begun()), vec![tool_turn(&[("c1", "look", "{}")])]);
    let seen = calls_seen();
    let into = Rc::clone(&seen);
    s.tool = Box::new(move |call| {
        into.borrow_mut().push(call_json(call));
        if call.unknown {
            settled(
                call,
                ToolOutcome::Unknown {
                    request_id: "q2".to_owned(),
                    effect: Effect::Write,
                    idempotent: false,
                    usage: None,
                },
            )
        } else {
            settled(call, returned(json!("x")))
        }
    });
    run(&mut s, start());
    record("unknown", &s, json!({ "calls": *seen.borrow() }));
    let saved = interrupt_state(&s);
    let mut d = Shell::new(
        restore_run_state("a", &saved, setup()),
        vec![text_turn(&["Done."], 10, 5)],
    );
    run(&mut d, resumed(json!({ "q2": { "answer": "denied" } })));
    record("unknown-denied", &d, json!({}));
    let mut restored = restore_run_state("a", &saved, setup());
    restored.journal = vec![begun()];
    let mut a = Shell::new(restored, vec![text_turn(&["Done."], 10, 5)]);
    let again = calls_seen();
    let into = Rc::clone(&again);
    a.tool = Box::new(move |call| {
        into.borrow_mut().push(call_json(call));
        settled(call, returned(json!("redone")))
    });
    run(&mut a, resumed(json!({ "q2": { "answer": "approved" } })));
    record("unknown-approved", &a, json!({ "calls": *again.borrow() }));
    let mut i = Shell::new(
        journaled(begun()),
        vec![
            tool_turn(&[("c1", "look", "{}")]),
            text_turn(&["Done."], 10, 5),
        ],
    );
    let runs = calls_seen();
    let into = Rc::clone(&runs);
    i.tool = Box::new(move |call| {
        into.borrow_mut().push(call_json(call));
        if call.unknown {
            settled(
                call,
                ToolOutcome::Unknown {
                    request_id: "q3".to_owned(),
                    effect: Effect::Write,
                    idempotent: true,
                    usage: None,
                },
            )
        } else {
            settled(call, returned(json!("ok")))
        }
    });
    run(&mut i, start());
    let kinds = support::shell::kinds(&i.commands);
    record(
        "unknown-idempotent",
        &i,
        json!({ "calls": *runs.borrow(), "kinds": kinds }),
    );

    // A journaled outcome settles without running; a checked write call is journaled.
    let coded = JournalEntry {
        key: "r:1:0".to_owned(),
        attempt: None,
        outcome: Some(SettledOutcome::Coded {
            code: ToolErrorCode::ToolTimeout,
            message: "slow".to_owned(),
            usage: None,
        }),
    };
    let mut s = Shell::new(
        journaled(coded),
        vec![
            tool_turn(&[("c1", "look", "{}")]),
            text_turn(&["Done."], 10, 5),
        ],
    );
    run(&mut s, start());
    record("journaled", &s, json!({}));
    let mut c = Shell::new(
        state(setup()),
        vec![
            tool_turn(&[("c1", "look", "{}"), ("c2", "look", "{}")]),
            text_turn(&["Done."], 10, 5),
        ],
    );
    c.tool = Box::new(|call| match (&call.begun, call.index) {
        (None, _) => LoopInput::ToolChecked { call: call.clone() },
        (Some(_), 0) => settled(
            call,
            ToolOutcome::Settled(SettledOutcome::Threw {
                error: SerializableError {
                    name: "Error".to_owned(),
                    message: "boom".to_owned(),
                    code: None,
                },
                usage: None,
            }),
        ),
        (Some(_), _) => settled(
            call,
            ToolOutcome::Invalid {
                issues: vec!["a".to_owned(), "b".to_owned()],
                usage: None,
            },
        ),
    });
    run(&mut c, start());
    let kinds = support::shell::kinds(&c.commands);
    record("checked", &c, json!({ "kinds": kinds }));

    // Recoveries from each checkpoint.
    let mut a = Shell::new(state(setup()), vec![text_turn(&["Done."], 10, 5)]);
    run(&mut a, recovering(CheckpointPoint::Created, "x"));
    record("recover-created", &a, json!({}));
    let at_step = |state: RunState| RunState { step: 1, ..state };
    let mut b = Shell::new(at_step(state(setup())), vec![text_turn(&["Done."], 10, 5)]);
    run(&mut b, recovering(CheckpointPoint::Model, "x"));
    record("recover-model", &b, json!({}));
    let reply: Message = serde_json::from_value(json!({
        "role": "assistant",
        "content": [
            { "type": "provider-data", "source": "s", "data": 1 },
            { "type": "text", "text": "Kept." },
        ],
    }))
    .expect("a reply");
    let mut c = Shell::new(
        at_step(initial_run_state(
            "a",
            vec![user("Hi"), reply],
            with(|setup| setup.stream_text = StreamText::Held),
        )),
        Vec::new(),
    );
    run(&mut c, recovering(CheckpointPoint::Reply, "m9"));
    record("recover-reply", &c, json!({}));
    let calls: Message = serde_json::from_value(json!({
        "role": "assistant",
        "content": [{ "type": "tool-call", "callId": "c1", "name": "look", "input": "{}" }],
    }))
    .expect("a reply");
    let mut d = Shell::new(
        at_step(initial_run_state("a", vec![user("Hi"), calls], setup())),
        vec![text_turn(&["Done."], 10, 5)],
    );
    run(&mut d, recovering(CheckpointPoint::Reply, "m9"));
    record("recover-reply-tools", &d, json!({}));
    let mut e = Shell::new(
        at_step(state(with(|setup| setup.prepares = true))),
        vec![text_turn(&["Done."], 10, 5)],
    );
    run(&mut e, recovering(CheckpointPoint::Model, "x"));
    record("recover-model-prepared", &e, json!({}));

    // Prepared requests: system changed, a tool invented, a tool not offered.
    let preparing =
        |prepare: Box<dyn FnMut(lugos_core::PreparedRequest) -> lugos_core::PreparedRequest>| {
            let mut s = Shell::new(
                initial_run_state(
                    "a",
                    vec![system(), user("Hi")],
                    with(|setup| setup.prepares = true),
                ),
                vec![
                    tool_turn(&[("c1", "look", "{}")]),
                    text_turn(&["Done."], 10, 5),
                ],
            );
            s.prepare = prepare;
            run(&mut s, start());
            s
        };
    let s = preparing(Box::new(|mut request| {
        request.messages.remove(0);
        request
    }));
    record("prepared-system", &s, json!({}));
    let s = preparing(Box::new(|mut request| {
        request.tools = vec![spec("other")];
        request
    }));
    record("prepared-invented", &s, json!({}));
    let s = preparing(Box::new(|mut request| {
        request.tools = Vec::new();
        request
    }));
    record("prepared-not-offered", &s, json!({}));

    // Provider data and a coded result, with a model error part never sent.
    let mut turn = parts(json!([{ "type": "provider-data", "source": "s", "data": { "id": 1 } }]));
    turn.extend(tool_turn(&[("c1", "look", "{}")]));
    let mut s = Shell::new(state(setup()), vec![turn, text_turn(&["Done."], 10, 5)]);
    s.tool = Box::new(|call| {
        settled(
            call,
            ToolOutcome::Settled(SettledOutcome::Coded {
                code: ToolErrorCode::ToolFailed,
                message: "nope".to_owned(),
                usage: None,
            }),
        )
    });
    run(&mut s, start());
    record("provider-data", &s, json!({ "requests": s.requests }));
    let mut e = Shell::new(
        state(setup()),
        vec![parts(
            json!([{ "type": "error", "error": "plain", "requestSent": false }]),
        )],
    );
    run(&mut e, start());
    record("error-unsent", &e, json!({}));
    out
}

/// One scenario's expected outcome.
struct Expected {
    name: &'static str,
    status: &'static str,
    types: &'static [&'static str],
    events: &'static [&'static str],
    seen: Option<&'static str>,
}

/// The events compared in full: those that carry a decision of the state machine. An interrupt
/// is compared by its request; its state is the serialized run state of the same events.
fn decisive(event: &Value) -> Option<Value> {
    match event["type"].as_str() {
        Some("interrupt") => Some(json!({ "type": "interrupt", "request": event["request"] })),
        Some("tool.result" | "run.finished" | "run.error" | "decision" | "usage") => {
            Some(event.clone())
        }
        _ => None,
    }
}

/// Given 46 scenarios driven through the test shell, when the state machine runs each, then its
/// final status, the type of every event, the decisive events and what the shell saw equal the
/// reference's
#[test]
fn every_path_as_the_reference() {
    let got = scenarios();
    let names: Vec<&str> = got.iter().map(|(name, _)| *name).collect();
    let expected_names: Vec<&str> = EXPECTED.iter().map(|expected| expected.name).collect();
    assert_eq!(names, expected_names);
    for ((name, value), expected) in got.iter().zip(EXPECTED) {
        assert_eq!(value["status"], json!(expected.status), "{name}: status");
        let events = value["events"].as_array().expect("events");
        let types: Vec<&str> = events
            .iter()
            .filter_map(|event| event["type"].as_str())
            .collect();
        assert_eq!(types, expected.types, "{name}: event types");
        let decisive_events: Vec<Value> = events.iter().filter_map(decisive).collect();
        let parsed: Vec<Value> = expected
            .events
            .iter()
            .map(|text| serde_json::from_str(text).expect("an expected event"))
            .collect();
        assert_eq!(decisive_events, parsed, "{name}: decisive events");
        if let Some(seen) = expected.seen {
            let seen: Map<String, Value> = serde_json::from_str(seen).expect("what the shell saw");
            for (key, wanted) in seen {
                assert_eq!(value[&key], wanted, "{name}: {key}");
            }
        }
    }
}

/// The reference's answers, scenario by scenario: the final status, every event's type, the
/// events that carry a decision of the state machine (usage, results, decisions, interrupt
/// requests, the end), and what the shell saw for some (requests, tool calls, appended
/// exchanges, command kinds).
const EXPECTED: &[Expected] = &[
    Expected {
        name: "tools",
        status: "finished",
        types: &[
            "run.started",
            "step.started",
            "usage",
            "tool.call",
            "tool.call",
            "tool.call",
            "tool.result",
            "tool.result",
            "tool.result",
            "step.started",
            "text.delta",
            "usage",
            "run.finished",
        ],
        events: &[
            r#"{"type":"usage","usage":{"inputTokens":10,"outputTokens":5}}"#,
            r#"{"type":"tool.result","result":{"callId":"c1","name":"look","kind":"value","output":"seen"}}"#,
            r#"{"type":"tool.result","result":{"callId":"c2","name":"nope","kind":"error","output":{"code":"unknown_tool","message":"Unknown tool: nope"}}}"#,
            r#"{"type":"tool.result","result":{"callId":"c3","name":"look","kind":"error","output":{"code":"input_invalid","message":"Invalid input: not valid JSON"}}}"#,
            r#"{"type":"usage","usage":{"inputTokens":10,"outputTokens":5}}"#,
            r#"{"type":"run.finished","stopReason":"end","output":"Done."}"#,
        ],
        seen: Some(
            r#"{"requests":[{"messages":[{"role":"user","content":[{"type":"text","text":"Hi"}]}],"tools":[{"name":"look","description":"Does.","inputSchema":{"type":"object"}}],"toolChoice":"auto","responseFormat":{"type":"text"}},{"messages":[{"role":"user","content":[{"type":"text","text":"Hi"}]},{"role":"assistant","content":[{"type":"tool-call","callId":"c1","name":"look","input":"{}"},{"type":"tool-call","callId":"c2","name":"nope","input":"{}"},{"type":"tool-call","callId":"c3","name":"look","input":"x"}]},{"role":"tool","content":[{"type":"tool-result","callId":"c1","name":"look","kind":"value","output":"seen"},{"type":"tool-result","callId":"c2","name":"nope","kind":"error","output":{"code":"unknown_tool","message":"Unknown tool: nope"}},{"type":"tool-result","callId":"c3","name":"look","kind":"error","output":{"code":"input_invalid","message":"Invalid input: not valid JSON"}}]}],"tools":[{"name":"look","description":"Does.","inputSchema":{"type":"object"}}],"toolChoice":"auto","responseFormat":{"type":"text"}}]}"#,
        ),
    },
    Expected {
        name: "before-tool",
        status: "finished",
        types: &[
            "run.started",
            "step.started",
            "usage",
            "tool.call",
            "tool.call",
            "tool.call",
            "decision",
            "decision",
            "decision",
            "tool.result",
            "tool.result",
            "interrupt",
            "run.finished",
        ],
        events: &[
            r#"{"type":"usage","usage":{"inputTokens":10,"outputTokens":5}}"#,
            r#"{"type":"decision","hook":"beforeTool","decision":{"kind":"deny","reason":"no"}}"#,
            r#"{"type":"decision","hook":"beforeTool","decision":{"kind":"guide","feedback":"try"}}"#,
            r#"{"type":"decision","hook":"beforeTool","decision":{"kind":"interrupt","reason":"ask"}}"#,
            r#"{"type":"tool.result","result":{"callId":"c1","name":"look","kind":"denied","output":{"code":"denied","message":"no"}}}"#,
            r#"{"type":"tool.result","result":{"callId":"c2","name":"look","kind":"value","output":"try"}}"#,
            r#"{"type":"interrupt","request":{"requestId":"id-2","reason":"ask","call":{"callId":"c3","name":"look","input":"{}"},"effect":"write"}}"#,
            r#"{"type":"run.finished","stopReason":"interrupted"}"#,
        ],
        seen: None,
    },
    Expected {
        name: "before-tool-resumed",
        status: "finished",
        types: &[
            "run.started",
            "tool.result",
            "step.started",
            "text.delta",
            "usage",
            "run.finished",
        ],
        events: &[
            r#"{"type":"tool.result","result":{"callId":"c3","name":"look","kind":"value","output":{"editedInput":{"x":1},"output":"seen"}}}"#,
            r#"{"type":"usage","usage":{"inputTokens":10,"outputTokens":5}}"#,
            r#"{"type":"run.finished","stopReason":"end","output":"Done."}"#,
        ],
        seen: None,
    },
    Expected {
        name: "before-tool-denied",
        status: "finished",
        types: &[
            "run.started",
            "tool.result",
            "step.started",
            "text.delta",
            "usage",
            "run.finished",
        ],
        events: &[
            r#"{"type":"tool.result","result":{"callId":"c3","name":"look","kind":"denied","output":{"code":"denied","message":"nope"}}}"#,
            r#"{"type":"usage","usage":{"inputTokens":10,"outputTokens":5}}"#,
            r#"{"type":"run.finished","stopReason":"end","output":"Done."}"#,
        ],
        seen: None,
    },
    Expected {
        name: "after-tool",
        status: "finished",
        types: &[
            "run.started",
            "step.started",
            "usage",
            "tool.call",
            "tool.call",
            "decision",
            "decision",
            "tool.result",
            "tool.result",
            "step.started",
            "text.delta",
            "usage",
            "run.finished",
        ],
        events: &[
            r#"{"type":"usage","usage":{"inputTokens":10,"outputTokens":5}}"#,
            r#"{"type":"decision","hook":"afterTool","decision":{"kind":"deny","reason":"d"}}"#,
            r#"{"type":"decision","hook":"afterTool","decision":{"kind":"guide","feedback":"g"}}"#,
            r#"{"type":"tool.result","result":{"callId":"c1","name":"look","kind":"value","output":"g"}}"#,
            r#"{"type":"tool.result","result":{"callId":"c2","name":"look","kind":"denied","output":{"code":"denied","message":"d"}}}"#,
            r#"{"type":"usage","usage":{"inputTokens":10,"outputTokens":5}}"#,
            r#"{"type":"run.finished","stopReason":"end","output":"Done."}"#,
        ],
        seen: None,
    },
    Expected {
        name: "after-tool-interrupt",
        status: "finished",
        types: &[
            "run.started",
            "step.started",
            "usage",
            "tool.call",
            "decision",
            "run.error",
        ],
        events: &[
            r#"{"type":"usage","usage":{"inputTokens":10,"outputTokens":5}}"#,
            r#"{"type":"decision","hook":"afterTool","decision":{"kind":"interrupt","reason":"x"}}"#,
            r#"{"type":"run.error","error":{"name":"LugosConfigError","message":"afterTool cannot interrupt a run","code":"config_invalid"}}"#,
        ],
        seen: None,
    },
    Expected {
        name: "before-model",
        status: "finished",
        types: &[
            "run.started",
            "decision",
            "step.started",
            "usage",
            "tool.call",
            "tool.result",
            "decision",
            "run.finished",
        ],
        events: &[
            r#"{"type":"decision","hook":"beforeModel","decision":{"kind":"guide","feedback":"hint"}}"#,
            r#"{"type":"usage","usage":{"inputTokens":10,"outputTokens":5}}"#,
            r#"{"type":"tool.result","result":{"callId":"c1","name":"look","kind":"value","output":"seen"}}"#,
            r#"{"type":"decision","hook":"beforeModel","decision":{"kind":"deny","reason":"stop"}}"#,
            r#"{"type":"run.finished","stopReason":"denied"}"#,
        ],
        seen: Some(
            r#"{"requests":[{"messages":[{"role":"user","content":[{"type":"text","text":"Hi"}]},{"role":"user","content":[{"type":"text","text":"hint"}]}],"tools":[{"name":"look","description":"Does.","inputSchema":{"type":"object"}}],"toolChoice":"auto","responseFormat":{"type":"text"}}]}"#,
        ),
    },
    Expected {
        name: "before-model-interrupt",
        status: "finished",
        types: &["run.started", "decision", "interrupt", "run.finished"],
        events: &[
            r#"{"type":"decision","hook":"beforeModel","decision":{"kind":"interrupt","reason":"pay?"}}"#,
            r#"{"type":"interrupt","request":{"requestId":"id-1","reason":"pay?"}}"#,
            r#"{"type":"run.finished","stopReason":"interrupted"}"#,
        ],
        seen: None,
    },
    Expected {
        name: "before-model-approved",
        status: "finished",
        types: &[
            "run.started",
            "step.started",
            "text.delta",
            "usage",
            "run.finished",
        ],
        events: &[
            r#"{"type":"usage","usage":{"inputTokens":10,"outputTokens":5}}"#,
            r#"{"type":"run.finished","stopReason":"end","output":"Paid."}"#,
        ],
        seen: None,
    },
    Expected {
        name: "before-model-denied",
        status: "finished",
        types: &["run.started", "run.finished"],
        events: &[r#"{"type":"run.finished","stopReason":"denied"}"#],
        seen: None,
    },
    Expected {
        name: "after-model-held",
        status: "finished",
        types: &[
            "run.started",
            "step.started",
            "usage",
            "text.delta",
            "run.finished",
        ],
        events: &[
            r#"{"type":"usage","usage":{"inputTokens":10,"outputTokens":5}}"#,
            r#"{"type":"run.finished","stopReason":"end","output":"ab"}"#,
        ],
        seen: None,
    },
    Expected {
        name: "after-model-guide",
        status: "finished",
        types: &[
            "run.started",
            "step.started",
            "text.delta",
            "usage",
            "decision",
            "step.started",
            "text.delta",
            "usage",
            "decision",
            "run.finished",
        ],
        events: &[
            r#"{"type":"usage","usage":{"inputTokens":10,"outputTokens":5}}"#,
            r#"{"type":"decision","hook":"afterModel","decision":{"kind":"guide","feedback":"again"}}"#,
            r#"{"type":"usage","usage":{"inputTokens":10,"outputTokens":5}}"#,
            r#"{"type":"decision","hook":"afterModel","decision":{"kind":"deny","reason":"no"}}"#,
            r#"{"type":"run.finished","stopReason":"denied"}"#,
        ],
        seen: None,
    },
    Expected {
        name: "end-tool",
        status: "finished",
        types: &[
            "run.started",
            "step.started",
            "usage",
            "tool.call",
            "tool.call",
            "tool.result",
            "run.finished",
            "tool.result",
        ],
        events: &[
            r#"{"type":"usage","usage":{"inputTokens":10,"outputTokens":5}}"#,
            r#"{"type":"tool.result","result":{"callId":"c2","name":"look","kind":"value","output":"seen"}}"#,
            r#"{"type":"run.finished","stopReason":"end","output":{"ok":true}}"#,
            r#"{"type":"tool.result","result":{"callId":"c1","name":"answer","kind":"value","output":{"ok":true}}}"#,
        ],
        seen: None,
    },
    Expected {
        name: "end-tool-missing",
        status: "finished",
        types: &["run.started", "step.started", "usage", "run.error"],
        events: &[
            r#"{"type":"usage","usage":{"inputTokens":10,"outputTokens":5}}"#,
            r#"{"type":"run.error","error":{"name":"LugosError","message":"the reply calls no tool, and only the end tool answer ends the run","code":"tool_call_missing"}}"#,
        ],
        seen: None,
    },
    Expected {
        name: "json-valid",
        status: "finished",
        types: &[
            "run.started",
            "step.started",
            "text.delta",
            "usage",
            "run.finished",
        ],
        events: &[
            r#"{"type":"usage","usage":{"inputTokens":10,"outputTokens":5}}"#,
            r#"{"type":"run.finished","stopReason":"end","output":{"a":1}}"#,
        ],
        seen: None,
    },
    Expected {
        name: "json-issues",
        status: "finished",
        types: &[
            "run.started",
            "step.started",
            "text.delta",
            "usage",
            "run.error",
        ],
        events: &[
            r#"{"type":"usage","usage":{"inputTokens":10,"outputTokens":5}}"#,
            r#"{"type":"run.error","error":{"name":"LugosError","message":"the answer is not valid output: bad; worse","code":"output_invalid"}}"#,
        ],
        seen: None,
    },
    Expected {
        name: "json-invalid",
        status: "finished",
        types: &[
            "run.started",
            "step.started",
            "text.delta",
            "usage",
            "run.error",
        ],
        events: &[
            r#"{"type":"usage","usage":{"inputTokens":10,"outputTokens":5}}"#,
            r#"{"type":"run.error","error":{"name":"LugosError","message":"the answer is not valid output: not valid JSON","code":"output_invalid"}}"#,
        ],
        seen: None,
    },
    Expected {
        name: "conversation",
        status: "finished",
        types: &[
            "run.started",
            "step.started",
            "text.delta",
            "usage",
            "run.finished",
        ],
        events: &[
            r#"{"type":"usage","usage":{"inputTokens":10,"outputTokens":5}}"#,
            r#"{"type":"run.finished","stopReason":"end","output":"Done."}"#,
        ],
        seen: Some(
            r#"{"requests":[{"messages":[{"role":"system","content":"Answer."},{"role":"user","content":[{"type":"text","text":"Before"}]},{"role":"assistant","content":[{"type":"text","text":"{\"n\":1}"}]},{"role":"user","content":[{"type":"text","text":"Then"}]},{"role":"assistant","content":[{"type":"text","text":"text"}]},{"role":"user","content":[{"type":"text","text":"Hi"}]}],"tools":[{"name":"look","description":"Does.","inputSchema":{"type":"object"}}],"toolChoice":"auto","responseFormat":{"type":"text"}}],"appended":[{"runId":"r","input":"Hi","output":"Done."}]}"#,
        ),
    },
    Expected {
        name: "budget-input",
        status: "finished",
        types: &["run.started", "run.finished"],
        events: &[r#"{"type":"run.finished","stopReason":"budget"}"#],
        seen: None,
    },
    Expected {
        name: "budget-output",
        status: "finished",
        types: &[
            "run.started",
            "step.started",
            "usage",
            "tool.call",
            "tool.result",
            "run.finished",
        ],
        events: &[
            r#"{"type":"usage","usage":{"inputTokens":10,"outputTokens":5}}"#,
            r#"{"type":"tool.result","result":{"callId":"c1","name":"look","kind":"value","output":"seen"}}"#,
            r#"{"type":"run.finished","stopReason":"budget"}"#,
        ],
        seen: Some(
            r#"{"requests":[{"messages":[{"role":"user","content":[{"type":"text","text":"Hi"}]}],"tools":[{"name":"look","description":"Does.","inputSchema":{"type":"object"}}],"toolChoice":"auto","responseFormat":{"type":"text"},"maxOutputTokens":5}]}"#,
        ),
    },
    Expected {
        name: "max-steps",
        status: "finished",
        types: &[
            "run.started",
            "step.started",
            "usage",
            "tool.call",
            "tool.result",
            "run.finished",
        ],
        events: &[
            r#"{"type":"usage","usage":{"inputTokens":10,"outputTokens":5}}"#,
            r#"{"type":"tool.result","result":{"callId":"c1","name":"look","kind":"value","output":"seen"}}"#,
            r#"{"type":"run.finished","stopReason":"max_steps"}"#,
        ],
        seen: None,
    },
    Expected {
        name: "no-finish",
        status: "finished",
        types: &[
            "run.started",
            "step.started",
            "text.delta",
            "usage",
            "run.error",
        ],
        events: &[
            r#"{"type":"usage","usage":{"inputTokens":203,"outputTokens":0,"estimated":true}}"#,
            r#"{"type":"run.error","error":{"name":"LugosError","message":"the model reply is incomplete (no finish part)","code":"model_incomplete"}}"#,
        ],
        seen: None,
    },
    Expected {
        name: "length",
        status: "finished",
        types: &["run.started", "step.started", "usage", "run.error"],
        events: &[
            r#"{"type":"usage","usage":{"inputTokens":1,"outputTokens":0,"estimated":true}}"#,
            r#"{"type":"run.error","error":{"name":"LugosError","message":"the model reply is incomplete (finish reason: length)","code":"model_incomplete"}}"#,
        ],
        seen: None,
    },
    Expected {
        name: "start-aborted",
        status: "finished",
        types: &["run.started", "run.finished"],
        events: &[r#"{"type":"run.finished","stopReason":"aborted"}"#],
        seen: None,
    },
    Expected {
        name: "model-aborted",
        status: "finished",
        types: &[
            "run.started",
            "step.started",
            "text.delta",
            "usage",
            "run.finished",
        ],
        events: &[
            r#"{"type":"usage","usage":{"inputTokens":203,"outputTokens":0,"estimated":true}}"#,
            r#"{"type":"run.finished","stopReason":"aborted"}"#,
        ],
        seen: None,
    },
    Expected {
        name: "aborted",
        status: "finished",
        types: &["run.finished"],
        events: &[r#"{"type":"run.finished","stopReason":"aborted"}"#],
        seen: None,
    },
    Expected {
        name: "lease-lost",
        status: "finished",
        types: &["run.started", "run.error"],
        events: &[
            r#"{"type":"run.error","error":{"name":"LugosError","message":"another execution holds the run","code":"lease_lost"}}"#,
        ],
        seen: None,
    },
    Expected {
        name: "store-failed",
        status: "finished",
        types: &["run.error"],
        events: &[
            r#"{"type":"run.error","error":{"name":"LugosError","message":"disk full","code":"run_store_failed"}}"#,
        ],
        seen: None,
    },
    Expected {
        name: "elicitation",
        status: "finished",
        types: &[
            "run.started",
            "step.started",
            "usage",
            "tool.call",
            "interrupt",
            "run.finished",
        ],
        events: &[
            r#"{"type":"usage","usage":{"inputTokens":10,"outputTokens":5}}"#,
            r#"{"type":"interrupt","request":{"requestId":"q1","reason":"look needs an answer","call":{"callId":"c1","name":"look","input":"{}"},"effect":"external","elicitation":{"message":"Which?","requestedSchema":{"type":"object"}},"carry":{"k":1}}}"#,
            r#"{"type":"run.finished","stopReason":"interrupted"}"#,
        ],
        seen: None,
    },
    Expected {
        name: "elicitation-resumed",
        status: "finished",
        types: &[
            "run.started",
            "usage",
            "tool.result",
            "step.started",
            "text.delta",
            "usage",
            "run.finished",
        ],
        events: &[
            r#"{"type":"usage","usage":{"inputTokens":3,"outputTokens":0}}"#,
            r#"{"type":"tool.result","result":{"callId":"c1","name":"look","kind":"value","output":"done"}}"#,
            r#"{"type":"usage","usage":{"inputTokens":10,"outputTokens":5}}"#,
            r#"{"type":"run.finished","stopReason":"end","output":"Done."}"#,
        ],
        seen: Some(
            r#"{"calls":[{"index":0,"key":"r:1:0","callId":"c1","name":"look","input":{},"approved":true,"answer":{"pick":2},"carry":{"k":1},"attempt":"q1"}]}"#,
        ),
    },
    Expected {
        name: "unknown",
        status: "finished",
        types: &[
            "run.started",
            "step.started",
            "usage",
            "tool.call",
            "interrupt",
            "run.finished",
        ],
        events: &[
            r#"{"type":"usage","usage":{"inputTokens":10,"outputTokens":5}}"#,
            r#"{"type":"interrupt","request":{"requestId":"q2","reason":"look may have run: its outcome is unknown","call":{"callId":"c1","name":"look","input":"{}"},"effect":"write","outcomeUnknown":{"key":"r:1:0"}}}"#,
            r#"{"type":"run.finished","stopReason":"interrupted"}"#,
        ],
        seen: Some(
            r#"{"calls":[{"index":0,"key":"r:1:0","callId":"c1","name":"look","input":{},"unknown":true}]}"#,
        ),
    },
    Expected {
        name: "unknown-denied",
        status: "finished",
        types: &[
            "run.started",
            "tool.result",
            "step.started",
            "text.delta",
            "usage",
            "run.finished",
        ],
        events: &[
            r#"{"type":"tool.result","result":{"callId":"c1","name":"look","kind":"error","output":{"code":"tool_outcome_unknown","message":"The approver denied this call."}}}"#,
            r#"{"type":"usage","usage":{"inputTokens":10,"outputTokens":5}}"#,
            r#"{"type":"run.finished","stopReason":"end","output":"Done."}"#,
        ],
        seen: None,
    },
    Expected {
        name: "unknown-approved",
        status: "finished",
        types: &[
            "run.started",
            "tool.result",
            "step.started",
            "text.delta",
            "usage",
            "run.finished",
        ],
        events: &[
            r#"{"type":"tool.result","result":{"callId":"c1","name":"look","kind":"value","output":"redone"}}"#,
            r#"{"type":"usage","usage":{"inputTokens":10,"outputTokens":5}}"#,
            r#"{"type":"run.finished","stopReason":"end","output":"Done."}"#,
        ],
        seen: Some(
            r#"{"calls":[{"index":0,"key":"r:1:0","callId":"c1","name":"look","input":{},"approved":true,"attempt":"q2"}]}"#,
        ),
    },
    Expected {
        name: "unknown-idempotent",
        status: "finished",
        types: &[
            "run.started",
            "step.started",
            "usage",
            "tool.call",
            "tool.result",
            "step.started",
            "text.delta",
            "usage",
            "run.finished",
        ],
        events: &[
            r#"{"type":"usage","usage":{"inputTokens":10,"outputTokens":5}}"#,
            r#"{"type":"tool.result","result":{"callId":"c1","name":"look","kind":"value","output":"ok"}}"#,
            r#"{"type":"usage","usage":{"inputTokens":10,"outputTokens":5}}"#,
            r#"{"type":"run.finished","stopReason":"end","output":"Done."}"#,
        ],
        seen: Some(
            r#"{"calls":[{"index":0,"key":"r:1:0","callId":"c1","name":"look","input":{},"unknown":true},{"index":0,"key":"r:1:0","callId":"c1","name":"look","input":{},"begun":{"key":"r:1:0"}}],"kinds":["save","run.started","save","step.started","call-model","usage","save","tool.call","run-tools","save","run-tools","save","tool.result","save","step.started","call-model","text.delta","usage","save","save","run.finished"]}"#,
        ),
    },
    Expected {
        name: "journaled",
        status: "finished",
        types: &[
            "run.started",
            "step.started",
            "usage",
            "tool.call",
            "tool.result",
            "step.started",
            "text.delta",
            "usage",
            "run.finished",
        ],
        events: &[
            r#"{"type":"usage","usage":{"inputTokens":10,"outputTokens":5}}"#,
            r#"{"type":"tool.result","result":{"callId":"c1","name":"look","kind":"error","output":{"code":"tool_timeout","message":"slow"}}}"#,
            r#"{"type":"usage","usage":{"inputTokens":10,"outputTokens":5}}"#,
            r#"{"type":"run.finished","stopReason":"end","output":"Done."}"#,
        ],
        seen: None,
    },
    Expected {
        name: "checked",
        status: "finished",
        types: &[
            "run.started",
            "step.started",
            "usage",
            "tool.call",
            "tool.call",
            "tool.result",
            "tool.result",
            "step.started",
            "text.delta",
            "usage",
            "run.finished",
        ],
        events: &[
            r#"{"type":"usage","usage":{"inputTokens":10,"outputTokens":5}}"#,
            r#"{"type":"tool.result","result":{"callId":"c1","name":"look","kind":"error","output":{"code":"tool_failed","message":"Error: boom"}}}"#,
            r#"{"type":"tool.result","result":{"callId":"c2","name":"look","kind":"error","output":{"code":"input_invalid","message":"Invalid input: a; b"}}}"#,
            r#"{"type":"usage","usage":{"inputTokens":10,"outputTokens":5}}"#,
            r#"{"type":"run.finished","stopReason":"end","output":"Done."}"#,
        ],
        seen: Some(
            r#"{"kinds":["save","run.started","save","step.started","call-model","usage","save","tool.call","tool.call","run-tools","save","run-tools","run-tools","save","tool.result","tool.result","save","step.started","call-model","text.delta","usage","save","save","run.finished","save"]}"#,
        ),
    },
    Expected {
        name: "recover-created",
        status: "finished",
        types: &[
            "run.started",
            "step.started",
            "text.delta",
            "usage",
            "run.finished",
        ],
        events: &[
            r#"{"type":"usage","usage":{"inputTokens":10,"outputTokens":5}}"#,
            r#"{"type":"run.finished","stopReason":"end","output":"Done."}"#,
        ],
        seen: None,
    },
    Expected {
        name: "recover-model",
        status: "finished",
        types: &[
            "run.started",
            "usage",
            "step.started",
            "text.delta",
            "usage",
            "run.finished",
        ],
        events: &[
            r#"{"type":"usage","usage":{"inputTokens":203,"outputTokens":0,"estimated":true}}"#,
            r#"{"type":"usage","usage":{"inputTokens":10,"outputTokens":5}}"#,
            r#"{"type":"run.finished","stopReason":"end","output":"Done."}"#,
        ],
        seen: None,
    },
    Expected {
        name: "recover-reply",
        status: "finished",
        types: &["run.started", "text.delta", "run.finished"],
        events: &[r#"{"type":"run.finished","stopReason":"end","output":"Kept."}"#],
        seen: None,
    },
    Expected {
        name: "recover-reply-tools",
        status: "finished",
        types: &[
            "run.started",
            "tool.call",
            "tool.result",
            "step.started",
            "text.delta",
            "usage",
            "run.finished",
        ],
        events: &[
            r#"{"type":"tool.result","result":{"callId":"c1","name":"look","kind":"value","output":"seen"}}"#,
            r#"{"type":"usage","usage":{"inputTokens":10,"outputTokens":5}}"#,
            r#"{"type":"run.finished","stopReason":"end","output":"Done."}"#,
        ],
        seen: None,
    },
    Expected {
        name: "recover-model-prepared",
        status: "finished",
        types: &[
            "run.started",
            "usage",
            "step.started",
            "text.delta",
            "usage",
            "run.finished",
        ],
        events: &[
            r#"{"type":"usage","usage":{"inputTokens":203,"outputTokens":0,"estimated":true}}"#,
            r#"{"type":"usage","usage":{"inputTokens":10,"outputTokens":5}}"#,
            r#"{"type":"run.finished","stopReason":"end","output":"Done."}"#,
        ],
        seen: None,
    },
    Expected {
        name: "prepared-system",
        status: "finished",
        types: &["run.started", "run.error"],
        events: &[
            r#"{"type":"run.error","error":{"name":"LugosError","message":"the prepared request is invalid: its system messages changed","code":"request_invalid"}}"#,
        ],
        seen: None,
    },
    Expected {
        name: "prepared-invented",
        status: "finished",
        types: &["run.started", "run.error"],
        events: &[
            r#"{"type":"run.error","error":{"name":"LugosError","message":"the prepared request is invalid: a tool spec is not one of the agent's: other","code":"request_invalid"}}"#,
        ],
        seen: None,
    },
    Expected {
        name: "prepared-not-offered",
        status: "finished",
        types: &[
            "run.started",
            "step.started",
            "usage",
            "tool.call",
            "tool.result",
            "step.started",
            "text.delta",
            "usage",
            "run.finished",
        ],
        events: &[
            r#"{"type":"usage","usage":{"inputTokens":10,"outputTokens":5}}"#,
            r#"{"type":"tool.result","result":{"callId":"c1","name":"look","kind":"error","output":{"code":"tool_not_offered","message":"Tool not offered at this step: look"}}}"#,
            r#"{"type":"usage","usage":{"inputTokens":10,"outputTokens":5}}"#,
            r#"{"type":"run.finished","stopReason":"end","output":"Done."}"#,
        ],
        seen: None,
    },
    Expected {
        name: "provider-data",
        status: "finished",
        types: &[
            "run.started",
            "step.started",
            "usage",
            "tool.call",
            "tool.result",
            "step.started",
            "text.delta",
            "usage",
            "run.finished",
        ],
        events: &[
            r#"{"type":"usage","usage":{"inputTokens":10,"outputTokens":5}}"#,
            r#"{"type":"tool.result","result":{"callId":"c1","name":"look","kind":"error","output":{"code":"tool_failed","message":"nope"}}}"#,
            r#"{"type":"usage","usage":{"inputTokens":10,"outputTokens":5}}"#,
            r#"{"type":"run.finished","stopReason":"end","output":"Done."}"#,
        ],
        seen: Some(
            r#"{"requests":[{"messages":[{"role":"user","content":[{"type":"text","text":"Hi"}]}],"tools":[{"name":"look","description":"Does.","inputSchema":{"type":"object"}}],"toolChoice":"auto","responseFormat":{"type":"text"}},{"messages":[{"role":"user","content":[{"type":"text","text":"Hi"}]},{"role":"assistant","content":[{"type":"provider-data","source":"s","data":{"id":1}},{"type":"tool-call","callId":"c1","name":"look","input":"{}"}]},{"role":"tool","content":[{"type":"tool-result","callId":"c1","name":"look","kind":"error","output":{"code":"tool_failed","message":"nope"}}]}],"tools":[{"name":"look","description":"Does.","inputSchema":{"type":"object"}}],"toolChoice":"auto","responseFormat":{"type":"text"}}]}"#,
        ),
    },
    Expected {
        name: "error-unsent",
        status: "finished",
        types: &["run.started", "step.started", "run.error"],
        events: &[r#"{"type":"run.error","error":{"name":"Error","message":"plain"}}"#],
        seen: None,
    },
];
