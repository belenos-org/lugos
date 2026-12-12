// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! The run cases of `conformance/fixtures/runs/` (ADR 0018, section 5), as two processes.

use super::{Conversations, MapConversationStore, MapRunStore, Plant};
use futures::channel::oneshot;
use futures::executor::block_on;
use futures::future::{self, BoxFuture};
use futures::stream::{self, BoxStream};
use futures::{FutureExt, StreamExt};
use lugos_core::{
    AbortController, Acquired, AgentEvent, AgentOptions, ApprovalAnswer, Approvals, BoxError,
    Budget, CheckpointPoint, Conversation, ConversationExchange, ConversationStore, Created,
    Decision, Effect, JournalEntry, Lease, Middleware, ModelPort, ModelRequest, ModelStreamPart,
    RecordLease, RunHandle, RunInput, RunOptions, RunRecord, RunResult, RunStatus, RunStore,
    RunWrite, Save, SavePort, Tool, ToolContext, ToolElicitation, ToolError, ToolOutput, ToolSpec,
    Written as Saved, define_agent, tool_content,
};
use lugos_testing::{FixedClock, canonical, fixed_clock, sequential_ids};
use serde_json::{Value, json};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

/// One run case: its folder's name and `resume.json`.
pub struct Case {
    pub name: String,
    pub folder: PathBuf,
    pub setup: Value,
}

impl Case {
    /// A file of the case's folder, as text.
    pub fn file(&self, name: &str) -> String {
        std::fs::read_to_string(self.folder.join(name)).expect("the fixture file is readable")
    }

    /// A file of the case's folder, as text, if it has it.
    pub fn optional_file(&self, name: &str) -> Option<String> {
        self.folder.join(name).exists().then(|| self.file(name))
    }
}

fn runs_folder() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../conformance/fixtures/runs")
}

/// The two media cases in the run-fixture form (M21, ADR 0026 §6), outside the list of `cases`.
fn media_folder() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../conformance/fixtures/media/runs")
}

/// The cases of a tool call that runs again, outside the list of `cases` (ADR 0008, section 4).
fn retries_folder() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../conformance/fixtures/retries")
}

/// Every run case, by folder name.
pub fn cases() -> Vec<Case> {
    cases_in(&runs_folder())
}

/// The media cases, by folder name.
pub fn media_cases() -> Vec<Case> {
    cases_in(&media_folder())
}

/// The cases of a tool call that runs again, by folder name.
pub fn retry_cases() -> Vec<Case> {
    cases_in(&retries_folder())
}

/// Every case of `folder`, by folder name.
fn cases_in(folder: &Path) -> Vec<Case> {
    let mut names: Vec<String> = std::fs::read_dir(folder)
        .expect("the fixtures folder is readable")
        .map(|entry| entry.expect("an entry").file_name().to_string_lossy().into_owned())
        .collect();
    names.sort();
    names
        .into_iter()
        .map(|name| {
            let folder = folder.join(&name);
            let text = std::fs::read_to_string(folder.join("resume.json")).expect("resume.json");
            Case { name, folder, setup: serde_json::from_str(&text).expect("resume.json is JSON") }
        })
        .collect()
}

/// The case named `name`.
pub fn case(name: &str) -> Case {
    cases().into_iter().find(|case| case.name == name).expect("the case exists")
}

/// One execution of a stub tool.
#[derive(Debug, Clone)]
pub struct Execution {
    pub tool: String,
    pub effect: String,
    pub key: String,
}

/// What happens to the abort case's late outcome once the run's result has resolved.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Late {
    /// The tool settles, and the test drives `residual()`.
    Released,
    /// The test drops `residual()`.
    Dropped,
    /// The tool never settles; `residual()` is kept, undriven.
    Never,
}

/// The writing process's outcome.
pub struct Written {
    pub record: RunRecord,
    pub conversation: Option<Value>,
    pub result: Value,
    pub log: Vec<String>,
    pub executions: Vec<Execution>,
    pub residual: Option<BoxFuture<'static, ()>>,
}

/// The resumed process's outcome.
pub struct Resumed {
    pub lines: Vec<String>,
    pub record: RunRecord,
    pub conversation: Option<Value>,
    pub executions: Vec<Execution>,
}

/// The executions of `write` tools, counted by idempotency key.
fn count_writes(executions: &[Execution]) -> Vec<(String, usize)> {
    let mut counts: Vec<(String, usize)> = Vec::new();
    for run in executions.iter().filter(|run| run.effect == "write") {
        match counts.iter_mut().find(|(key, _)| *key == run.key) {
            Some((_, count)) => *count += 1,
            None => counts.push((run.key.clone(), 1)),
        }
    }
    counts
}

impl Written {
    /// The executions of `write` tools, counted by idempotency key.
    pub fn write_executions(&self) -> Vec<(String, usize)> {
        count_writes(&self.executions)
    }
}

impl Resumed {
    /// The executions of `write` tools, counted by idempotency key.
    pub fn write_executions(&self) -> Vec<(String, usize)> {
        count_writes(&self.executions)
    }
}

/// The scripted model of one process: each model call streams the next turn's parts.
struct Scripted {
    id: String,
    turns: Vec<Vec<ModelStreamPart>>,
    calls: AtomicUsize,
}

impl ModelPort for Scripted {
    fn id(&self) -> &str {
        &self.id
    }

    fn stream(&self, _request: ModelRequest) -> BoxStream<'static, ModelStreamPart> {
        let call = self.calls.fetch_add(1, Ordering::SeqCst);
        let turn = self.turns.get(call).cloned().expect("a scripted turn is left");
        stream::iter(turn).boxed()
    }
}

/// What the stub tools of one process share: their executions, the log of the abort's order, the
/// run's controller and the late outcome's release.
struct Hooks {
    executions: Mutex<Vec<Execution>>,
    log: Arc<Mutex<Vec<String>>>,
    controller: AbortController,
    late: Mutex<Option<oneshot::Receiver<()>>>,
    never: bool,
}

/// Logs `dropped <tool>` if the tool's future is dropped before it settled.
struct DropGuard {
    tool: String,
    log: Arc<Mutex<Vec<String>>>,
    settled: bool,
}

impl Drop for DropGuard {
    fn drop(&mut self) {
        if !self.settled {
            self.log.lock().expect("unpoisoned").push(format!("dropped {}", self.tool));
        }
    }
}

/// A stub tool of `resume.json`: it answers each call of one process by tool call id.
struct StubTool {
    stub: Value,
    calls: Value,
    hooks: Arc<Hooks>,
}

impl Tool for StubTool {
    fn spec(&self) -> ToolSpec {
        serde_json::from_value(self.stub.clone()).expect("a tool spec")
    }

    fn effect(&self) -> Effect {
        serde_json::from_value(self.stub["effect"].clone()).expect("an effect")
    }

    fn idempotent(&self) -> bool {
        self.stub["idempotent"].as_bool().unwrap_or(false)
    }

    fn needs_approval<'a>(
        &'a self,
        _: &'a Value,
        _: &'a ToolContext,
    ) -> BoxFuture<'a, Result<bool, BoxError>> {
        future::ready(Ok(self.stub["needsApproval"].as_bool().unwrap_or(false))).boxed()
    }

    fn execute(
        &self,
        _input: Value,
        ctx: ToolContext,
    ) -> BoxFuture<'static, Result<ToolOutput, BoxError>> {
        let call = self.calls[&ctx.call_id].clone();
        let name = self.stub["name"].as_str().expect("a tool name").to_owned();
        let effect = self.stub["effect"].as_str().expect("an effect").to_owned();
        let hooks = Arc::clone(&self.hooks);
        async move {
            if call.is_null() {
                return Err(format!("no outcome for call {}", ctx.call_id).into());
            }
            let key = ctx.idempotency_key.clone();
            hooks.executions.lock().expect("unpoisoned").push(Execution {
                tool: name.clone(),
                effect,
                key,
            });
            if call["abort"] == true {
                hooks.log.lock().expect("unpoisoned").push(format!("execute {name}"));
                let mut guard =
                    DropGuard { tool: name.clone(), log: Arc::clone(&hooks.log), settled: false };
                hooks.controller.abort();
                let late = hooks.late.lock().expect("unpoisoned").take();
                match late {
                    Some(late) if !hooks.never => {
                        let _ = late.await;
                    }
                    _ => future::pending::<()>().await,
                }
                guard.settled = true;
                hooks.log.lock().expect("unpoisoned").push(format!("settled {name}"));
            }
            if let Some(message) = call["throw"].as_str() {
                return Err(message.into());
            }
            if call.get("error").is_some() {
                let code = serde_json::from_value(call["error"]["code"].clone())?;
                let message = call["error"]["message"].as_str().unwrap_or_default();
                return Ok(ToolOutput::Error(ToolError::new(code, message)));
            }
            if let Some(content) = call.get("content") {
                let content = serde_json::from_value(content.clone())?;
                return Ok(tool_content(content, call["output"].clone()));
            }
            if let Some(question) = call.get("elicitation") {
                let mut asked = ToolElicitation::new(serde_json::from_value(question.clone())?);
                asked.carry = call.get("carry").cloned();
                return Ok(ToolOutput::Elicitation(asked));
            }
            Ok(ToolOutput::Value(call.get("value").cloned().ok_or("no scripted value")?))
        }
        .boxed()
    }
}

/// The save point a save writes, as `resume.json` names the kill points.
fn point_of(save: &Save) -> &'static str {
    match save {
        Save::Checkpoint { point: CheckpointPoint::Created, .. } => "created",
        Save::Checkpoint { point: CheckpointPoint::Model, .. } => "model",
        Save::Checkpoint { .. } => "reply",
        Save::Interrupt { .. } => "interrupt",
        Save::Begin { .. } => "begin",
        Save::Settle { .. } => "settle",
        _ => "end",
    }
}

/// The save port of one process over a run store, as `runs.schema.json` states it: a new run's
/// port creates the record at its created save, at the lease's version, under the lease; every
/// later save writes under the lease and renews it to the lease clock's now plus `lease.ms`,
/// except the interrupt and end saves, which release it. A resumed run's port refuses a created
/// save. With a kill point, the process dies right after that save: every later save is lost.
struct Port {
    store: Arc<MapRunStore>,
    lease_ms: u64,
    clock: Arc<FixedClock>,
    owner: String,
    version: u64,
    journal: Vec<JournalEntry>,
    run_id: Mutex<Option<String>>,
    kill: Option<String>,
    killed: AtomicBool,
}

impl Port {
    async fn write(&self, save: Save) -> Result<Saved, BoxError> {
        use lugos_core::Clock;
        let expires_at = self.clock.now() + self.lease_ms;
        let id = self.run_id.lock().expect("unpoisoned").clone();
        if let Save::Checkpoint { point: CheckpointPoint::Created, state } = save {
            if id.is_some() {
                return Ok(Saved::Lost);
            }
            *self.run_id.lock().expect("unpoisoned") = Some(state.run_id.clone());
            let record = RunRecord {
                run_id: state.run_id.clone(),
                state,
                status: RunStatus::Running,
                end: None,
                version: self.version,
                lease: Some(RecordLease { owner: self.owner.clone(), expires_at }),
                journal: Vec::new(),
            };
            let created = self.store.create(record).await?;
            return Ok(if created == Created::Ok { Saved::Ok } else { Saved::Lost });
        }
        let Some(id) = id else { return Ok(Saved::Lost) };
        let mut update = RunWrite::default();
        match save {
            Save::Begin { entry } | Save::Settle { entry } => {
                update.entry = Some(entry);
                update.expires_at = Some(expires_at);
            }
            Save::Interrupt { state } => {
                update.state = Some(state);
                update.status = Some(RunStatus::Interrupted);
            }
            Save::End { state, end } => {
                update.state = Some(state);
                update.status = Some(RunStatus::Ended);
                update.end = Some(end);
            }
            Save::Checkpoint { state, .. } => {
                update.state = Some(state);
                update.expires_at = Some(expires_at);
            }
            _ => return Ok(Saved::Lost),
        }
        let lease = Lease { owner: self.owner.clone(), version: self.version, expires_at };
        self.store.write(&id, lease, update).await
    }
}

impl SavePort for Port {
    fn journal(&self) -> &[JournalEntry] {
        &self.journal
    }

    fn save(&self, save: Save) -> BoxFuture<'_, Result<Saved, BoxError>> {
        async move {
            if self.killed.load(Ordering::SeqCst) {
                return Ok(Saved::Lost);
            }
            let point = point_of(&save);
            let answer = self.write(save).await?;
            if self.kill.as_deref() == Some(point) {
                self.killed.store(true, Ordering::SeqCst);
            }
            Ok(answer)
        }
        .boxed()
    }
}

fn number(value: &Value) -> u64 {
    value.as_u64().expect("a whole number")
}

fn lease_clock(segment: &Value) -> Arc<FixedClock> {
    let clock = &segment["lease"]["clock"];
    Arc::new(fixed_clock(number(&clock["start"]), number(&clock["step"])))
}

/// The agent of one process, its stub tools sharing `hooks`.
fn agent_of(setup: &Value, segment: &Value, hooks: &Arc<Hooks>) -> lugos_core::Agent {
    let agent = &setup["agent"];
    let mut budget = Budget::new(number(&agent["budget"]["maxSteps"]));
    budget.max_input_tokens = agent["budget"]["maxInputTokens"].as_u64();
    budget.max_output_tokens = agent["budget"]["maxOutputTokens"].as_u64();
    let mut options = AgentOptions::default();
    options.name = agent["name"].as_str().expect("a name").to_owned();
    options.instructions = agent["instructions"].as_str().map(str::to_owned);
    if let Some(most) = agent["maxParallelTools"].as_u64() {
        options.max_parallel_tools = usize::try_from(most).expect("a small number");
    }
    options.end_on = segment.get("endOn").and_then(Value::as_str).map(str::to_owned);
    let clock = &segment["clock"];
    options.clock = Some(Arc::new(fixed_clock(number(&clock["start"]), number(&clock["step"]))));
    let prefix = segment["ids"]["prefix"].as_str().expect("an id prefix");
    options.ids = Some(Arc::new(sequential_ids(prefix)));
    // A resumed process may have its own tools, when a deployment removed or changed some.
    options.tools = segment
        .get("tools")
        .unwrap_or(&setup["tools"])
        .as_array()
        .expect("tools is an array")
        .iter()
        .map(|stub| {
            let calls = segment["calls"].clone();
            Arc::new(StubTool { stub: stub.clone(), calls, hooks: Arc::clone(hooks) })
                as Arc<dyn Tool>
        })
        .collect();
    if let Some(decisions) = segment.get("beforeTool").cloned() {
        let mut hook = Middleware::default();
        hook.before_tool = Some(Arc::new(move |_, call| {
            let decision = decisions.get(&call.call_id).cloned();
            let decision = decision.map_or(Ok(Decision::Proceed), serde_json::from_value);
            future::ready(decision.map_err(BoxError::from)).boxed()
        }));
        options.middleware = vec![hook];
    }
    let turns = serde_json::from_value(segment["turns"].clone()).expect("turns of parts");
    let model = setup["model"].as_str().expect("a model id").to_owned();
    let model = Arc::new(Scripted { id: model, turns, calls: AtomicUsize::new(0) });
    define_agent(model, budget, options).expect("the case's agent is valid")
}

fn hooks(late: Option<oneshot::Receiver<()>>, never: bool) -> Arc<Hooks> {
    Arc::new(Hooks {
        executions: Mutex::default(),
        log: Arc::default(),
        controller: AbortController::new(),
        late: Mutex::new(late),
        never,
    })
}

/// A conversation store holding `file`'s exchanges.
fn conversations(file: Option<&Value>) -> Arc<MapConversationStore> {
    let store = Arc::new(MapConversationStore::new(Conversations::None));
    if let Some(file) = file {
        let id = file["id"].as_str().expect("a conversation id");
        for exchange in file["exchanges"].as_array().expect("exchanges") {
            let exchange: ConversationExchange =
                serde_json::from_value(exchange.clone()).expect("an exchange");
            block_on(store.append(id, exchange)).expect("the exchange is stored");
        }
    }
    store
}

/// A conversation file: the id and every exchange the store holds for it.
fn conversation_file(store: &MapConversationStore, id: &str) -> Value {
    let exchanges = block_on(store.load(id, usize::MAX)).expect("the store loads");
    json!({ "id": id, "exchanges": exchanges })
}

/// A run's events, then its result.
fn drive(mut run: RunHandle, events: &mut Vec<AgentEvent>) -> RunResult {
    block_on(async {
        while let Some(event) = run.next().await {
            events.push(event);
        }
    });
    block_on(run.result())
}

/// The writing process: a new durable run of `write.input` through a save port over a fresh
/// run store, which dies after its kill point. The abort case's late outcome is then released,
/// dropped or never settles, as `late` says.
pub fn write_record_with(setup: &Value, late: Late) -> Written {
    let write = &setup["write"];
    let store = Arc::new(MapRunStore::new(Plant::None));
    let history = setup.get("conversation").map(
        |conversation| json!({ "id": conversation["id"], "exchanges": conversation["history"] }),
    );
    let conversation_store = conversations(history.as_ref());
    let port = Port {
        store: Arc::clone(&store),
        lease_ms: number(&setup["lease"]["ms"]),
        clock: lease_clock(write),
        owner: write["lease"]["owner"].as_str().expect("an owner").to_owned(),
        version: 0,
        journal: Vec::new(),
        run_id: Mutex::default(),
        kill: write["kill"].as_str().map(str::to_owned),
        killed: AtomicBool::new(false),
    };
    let (release, receiver) = oneshot::channel();
    let hooks = hooks(Some(receiver), late == Late::Never);
    let agent = agent_of(setup, write, &hooks);
    let mut options = RunOptions::default();
    options.signal = Some(hooks.controller.signal());
    options.durable = Some(Arc::new(port));
    let conversation_id = setup["conversation"]["id"].as_str().map(str::to_owned);
    if let Some(id) = &conversation_id {
        let store: Arc<dyn ConversationStore> = conversation_store.clone();
        options.conversation = Some(Conversation::new(store, Some(id.clone())));
    }
    let input: RunInput = serde_json::from_value(write["input"].clone()).expect("a run input");
    let mut run = agent.run(input, options).expect("the run starts");
    let residual = run.residual().boxed();
    let mut events = Vec::new();
    let result = drive(run, &mut events);
    hooks.log.lock().expect("unpoisoned").push("result".to_owned());
    let residual = match late {
        Late::Released => {
            let _ = release.send(());
            block_on(residual);
            None
        }
        Late::Dropped => {
            drop(residual);
            None
        }
        Late::Never => Some(residual),
    };
    let run_id = events
        .iter()
        .find_map(|event| match event {
            AgentEvent::RunStarted { run_id, .. } => Some(run_id.clone()),
            _ => None,
        })
        .expect("the writing run started");
    let record = block_on(store.load(&run_id)).expect("the store loads").expect("a record");
    let log = hooks.log.lock().expect("unpoisoned").clone();
    let executions = hooks.executions.lock().expect("unpoisoned").clone();
    Written {
        record,
        conversation: conversation_id.map(|id| conversation_file(&conversation_store, &id)),
        result: serde_json::to_value(result).expect("a result has a JSON form"),
        log,
        executions,
        residual,
    }
}

/// The answers of one round, from tool call ids to the requests of `record`'s state.
fn approvals_for(record: &RunRecord, answers: &Value) -> Approvals {
    record
        .state
        .approvals
        .iter()
        .filter_map(|request| {
            let answer = answers.get(&request.call.as_ref()?.call_id)?;
            let answer: ApprovalAnswer = serde_json::from_value(answer.clone()).ok()?;
            Some((request.request_id.clone(), answer))
        })
        .collect()
}

/// The resumed process: loads `record` (and `conversation`) into fresh stores and, for each round
/// of answers, acquires the lease and resumes the record's state under it, until a round does not
/// end interrupted or the store refuses the lease. Gives the canonical lines of every round's
/// events and the last result, and the stores' content afterwards.
pub fn resume_record(setup: &Value, record: RunRecord, conversation: Option<Value>) -> Resumed {
    let resume = &setup["resume"];
    let lease_ms = number(&setup["lease"]["ms"]);
    let store = Arc::new(MapRunStore::new(Plant::None));
    let run_id = record.run_id.clone();
    block_on(store.create(record)).expect("the record is stored");
    let conversation_store = conversations(conversation.as_ref());
    let clock = lease_clock(resume);
    let hooks = hooks(None, false);
    let agent = agent_of(setup, resume, &hooks);
    let owner = resume["lease"]["owner"].as_str().expect("an owner").to_owned();
    let mut events = Vec::new();
    let mut result = None;
    for answers in resume["answers"].as_array().expect("rounds of answers") {
        let Some(current) = block_on(store.load(&run_id)).expect("the store loads") else { break };
        let now = lugos_core::Clock::now(clock.as_ref());
        let lease = RecordLease { owner: owner.clone(), expires_at: now + lease_ms };
        let acquired = block_on(store.acquire(&run_id, current.version, lease, now));
        let Acquired::Ok(held) = acquired.expect("the store answers") else { break };
        let port = Port {
            store: Arc::clone(&store),
            lease_ms,
            clock: Arc::clone(&clock),
            owner: owner.clone(),
            version: held.version,
            journal: held.journal.clone(),
            run_id: Mutex::new(Some(run_id.clone())),
            kill: None,
            killed: AtomicBool::new(false),
        };
        let mut options = RunOptions::default();
        options.durable = Some(Arc::new(port));
        if conversation.is_some() {
            let store: Arc<dyn ConversationStore> = conversation_store.clone();
            options.conversation = Some(Conversation::new(store, None));
        }
        let approvals = approvals_for(&held, answers);
        let run = agent.resume(&held.state, approvals, options).expect("the run resumes");
        let ended = drive(run, &mut events);
        let interrupted = ended.stop_reason == Some(lugos_core::StopReason::Interrupted);
        result = Some(ended);
        if !interrupted {
            break;
        }
    }
    let lines = match result {
        None => Vec::new(),
        Some(result) => events
            .iter()
            .map(|event| serde_json::to_value(event).expect("an event has a JSON form"))
            .chain([json!({ "result": result })])
            .map(|line| canonical(&line))
            .collect(),
    };
    let record = block_on(store.load(&run_id)).expect("the store loads").expect("the record");
    let id = conversation.as_ref().map(|file| file["id"].as_str().expect("an id").to_owned());
    Resumed {
        lines,
        record,
        conversation: id.map(|id| conversation_file(&conversation_store, &id)),
        executions: hooks.executions.lock().expect("unpoisoned").clone(),
    }
}

/// The writing process, its late outcome released.
pub fn write_record(setup: &Value) -> Written {
    write_record_with(setup, Late::Released)
}
