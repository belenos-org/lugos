// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! A test shell for the pure state machine, as a run without a store sees it: it executes each
//! command of `transition` with scripted answers and feeds the outcome back, in the runtime's
//! order (the commands of an outcome run before the commands left).

use lugos_core::machine::{
    Command, Consult, Consulted, LoopInput, RunState, RunnableToolCall, transition,
};
use lugos_core::{
    AgentEvent, ConversationExchange, Decision, Effect, ModelRequest, ModelStreamPart,
    PreparedRequest, SettledOutcome, ToolOutcome,
};
use serde_json::{Value, json};
use std::collections::VecDeque;

/// Answers a run-tools call with the input fed back.
pub type ToolAnswer = Box<dyn FnMut(&RunnableToolCall) -> LoopInput>;
/// Decides a hook.
pub type Decide = Box<dyn FnMut(&Consult) -> Decision>;
/// Rewrites a prepared request.
pub type Prepare = Box<dyn FnMut(PreparedRequest) -> PreparedRequest>;
/// The issues of a structured answer.
pub type Check = Box<dyn FnMut(&Value) -> Vec<String>>;

/// The shell: its state, what it saw, and its scripted answers.
pub struct Shell {
    /// The state machine's state.
    pub state: RunState,
    /// The events emitted, in order.
    pub events: Vec<AgentEvent>,
    /// Every command executed, in order, events included.
    pub commands: Vec<Command>,
    /// The requests of the model calls.
    pub requests: Vec<ModelRequest>,
    /// The model's turns, one per model call.
    pub turns: VecDeque<Vec<ModelStreamPart>>,
    /// Answers each tool call; by default it returns `"seen"`.
    pub tool: ToolAnswer,
    /// Decides each hook; by default it proceeds.
    pub decide: Decide,
    /// Rewrites each prepared request; by default it keeps it.
    pub prepare: Prepare,
    /// The issues of a structured answer; by default none.
    pub check: Check,
    /// The history the conversation store loads.
    pub history: Vec<ConversationExchange>,
    /// The exchanges appended to the conversation.
    pub appended: Vec<ConversationExchange>,
    queue: VecDeque<Command>,
    ids: u64,
}

/// A tool answer that returns `value`.
pub fn returns(value: Value) -> ToolAnswer {
    Box::new(move |call| LoopInput::ToolSettled {
        index: call.index,
        outcome: ToolOutcome::Settled(SettledOutcome::Returned {
            value: value.clone(),
            usage: None,
        }),
        begun: call.begun.clone(),
    })
}

impl Shell {
    /// A shell over `state` whose model streams `turns`.
    pub fn new(state: RunState, turns: Vec<Vec<ModelStreamPart>>) -> Self {
        Self {
            state,
            events: Vec::new(),
            commands: Vec::new(),
            requests: Vec::new(),
            turns: turns.into(),
            tool: returns(json!("seen")),
            decide: Box::new(|_| Decision::Proceed),
            prepare: Box::new(|request| request),
            check: Box::new(|_| Vec::new()),
            history: Vec::new(),
            appended: Vec::new(),
            queue: VecDeque::new(),
            ids: 0,
        }
    }

    fn next_id(&mut self) -> String {
        self.ids += 1;
        format!("id-{}", self.ids)
    }

    /// Feeds `input`, then executes every command until none is left.
    pub fn run(&mut self, input: LoopInput) -> &mut Self {
        self.feed(input);
        while let Some(command) = self.queue.pop_front() {
            self.commands.push(command.clone());
            self.execute(command);
        }
        self
    }

    /// Feeds `input`, executes the commands until `stop` holds for the next one's kind, then
    /// drops the commands left, as a shell that stops there.
    pub fn step(&mut self, input: LoopInput, stop: impl Fn(&str) -> bool) -> &mut Self {
        self.feed(input);
        while let Some(command) = self.queue.front() {
            if stop(&kind(command)) {
                break;
            }
            let command = self.queue.pop_front().unwrap_or_else(|| unreachable!());
            self.commands.push(command.clone());
            self.execute(command);
        }
        self.queue.clear();
        self
    }

    fn feed(&mut self, input: LoopInput) {
        let next = transition(&self.state, input);
        self.state = next.state;
        for command in next.commands.into_iter().rev() {
            self.queue.push_front(command);
        }
    }

    fn execute(&mut self, command: Command) {
        match command {
            Command::Emit(event) => self.events.push(event),
            Command::Save(_) => self.feed(LoopInput::Saved),
            Command::Consult(consult) => {
                let decision = (self.decide)(&consult);
                let request_id =
                    matches!(decision, Decision::Interrupt { .. }).then(|| self.next_id());
                let effect =
                    matches!(consult.hook, Consulted::BeforeTool { .. }).then_some(Effect::Write);
                self.feed(LoopInput::Decided {
                    consult,
                    decision,
                    request_id,
                    effect,
                });
            }
            Command::CallModel(request) => {
                self.requests.push(request);
                let message_id = self.next_id();
                let turn = self.turns.pop_front().unwrap_or_default();
                for part in turn {
                    self.feed_part(message_id.clone(), part);
                }
                self.feed(LoopInput::ModelEnded);
            }
            Command::PrepareModel { request, .. } => {
                let request = (self.prepare)(request);
                self.feed(LoopInput::Prepared { request });
            }
            Command::RunTools { calls, .. } => {
                for call in calls {
                    let input = (self.tool)(&call);
                    self.feed(input);
                }
            }
            Command::CheckOutput { value } => {
                let issues = (self.check)(&value);
                self.feed(LoopInput::OutputChecked {
                    value: value.clone(),
                    parsed: value,
                    issues,
                });
            }
            Command::LoadConversation { .. } => {
                let exchanges = self.history.clone();
                self.feed(LoopInput::Loaded { exchanges });
            }
            Command::AppendConversation {
                exchange, output, ..
            } => {
                let parsed = exchange.output.clone();
                self.appended.push(exchange);
                self.feed(LoopInput::Appended { output, parsed });
            }
        }
    }

    fn feed_part(&mut self, message_id: String, part: ModelStreamPart) {
        // A part's commands (a live text delta) run before the next part is read.
        self.feed(LoopInput::ModelPart { message_id, part });
        let mut held = Vec::new();
        while let Some(Command::Emit(_)) = self.queue.front() {
            held.extend(self.queue.pop_front());
        }
        for command in held {
            self.commands.push(command.clone());
            self.execute(command);
        }
    }
}

/// The kind of a command: an event's type, or the command's own.
pub fn kind(command: &Command) -> String {
    let name = match command {
        Command::Emit(event) => {
            return json!(event)["type"].as_str().unwrap_or_default().to_owned();
        }
        Command::Save(_) => "save",
        Command::CallModel(_) => "call-model",
        Command::PrepareModel { .. } => "prepare-model",
        Command::RunTools { .. } => "run-tools",
        Command::CheckOutput { .. } => "check-output",
        Command::LoadConversation { .. } => "load-conversation",
        Command::AppendConversation { .. } => "append-conversation",
        Command::Consult(_) => "consult",
    };
    name.to_owned()
}

/// The kinds of `commands`.
pub fn kinds(commands: &[Command]) -> Vec<String> {
    commands.iter().map(kind).collect()
}
