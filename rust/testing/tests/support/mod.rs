// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Shared doubles of lugos-testing's tests.
#![allow(dead_code)]

pub mod approvals;
pub mod managed;
pub mod runs;
pub mod vectors;

use futures::FutureExt;
use futures::future::BoxFuture;
use lugos_core::BoxError;
use lugos_testing::{HttpRequest, HttpResponse};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

/// A fresh folder under the system's temporary folder, removed with its content on drop.
pub struct TempDir(PathBuf);

impl TempDir {
    pub fn new() -> Self {
        static COUNT: AtomicUsize = AtomicUsize::new(0);
        let name = format!(
            "lugos-cassettes-{}-{}",
            std::process::id(),
            COUNT.fetch_add(1, Ordering::SeqCst)
        );
        let path = std::env::temp_dir().join(name);
        std::fs::create_dir_all(&path).expect("a temporary folder");
        Self(path)
    }

    pub fn path(&self) -> &Path {
        &self.0
    }

    /// The names of the files it holds, sorted.
    pub fn files(&self) -> Vec<String> {
        let mut names: Vec<String> = std::fs::read_dir(&self.0)
            .expect("readable")
            .map(|entry| entry.expect("an entry").file_name().to_string_lossy().into_owned())
            .collect();
        names.sort();
        names
    }

    /// The one file it holds, as text.
    pub fn only_cassette(&self) -> String {
        let files = self.files();
        assert_eq!(files.len(), 1, "{files:?}");
        std::fs::read_to_string(self.0.join(&files[0])).expect("readable")
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// A response with `status`, `headers` and a text body.
pub fn response(status: u16, headers: &[(&str, &str)], body: &str) -> HttpResponse {
    HttpResponse {
        status,
        headers: headers.iter().map(|(k, v)| ((*k).to_owned(), (*v).to_owned())).collect(),
        body: body.as_bytes().to_vec(),
    }
}

/// A stand-in service that answers each request with the next of `replies` and keeps the
/// requests it received.
#[derive(Clone)]
pub struct Service {
    replies: Arc<Mutex<Vec<HttpResponse>>>,
    pub received: Arc<Mutex<Vec<HttpRequest>>>,
}

impl Service {
    pub fn new(replies: Vec<HttpResponse>) -> Self {
        Self { replies: Arc::new(Mutex::new(replies)), received: Arc::default() }
    }

    /// The transport: replies in order, then `none` with status 200.
    pub fn fetch(&self) -> Arc<dyn lugos_testing::Fetch> {
        let service = self.clone();
        Arc::new(
            move |request: HttpRequest| -> BoxFuture<'static, Result<HttpResponse, BoxError>> {
                service.received.lock().expect("lock").push(request);
                let mut replies = service.replies.lock().expect("lock");
                let reply =
                    if replies.is_empty() { response(200, &[], "none") } else { replies.remove(0) };
                async move { Ok(reply) }.boxed()
            },
        )
    }
}

/// A multipart/form-data body written by hand with `boundary`: text fields, then file parts
/// (name, file name, media type, bytes).
pub fn multipart(
    boundary: &str,
    fields: &[(&str, &str)],
    files: &[(&str, &str, &str, &[u8])],
) -> Vec<u8> {
    let mut body = Vec::new();
    for (name, value) in fields {
        body.extend(
            format!(
                "--{boundary}\r\nContent-Disposition: form-data; name=\"{name}\"\r\n\r\n{value}\r\n"
            )
            .bytes(),
        );
    }
    for (name, filename, media, bytes) in files {
        body.extend(
            format!(
                "--{boundary}\r\nContent-Disposition: form-data; name=\"{name}\"; filename=\"{filename}\"\r\nContent-Type: {media}\r\n\r\n"
            )
            .bytes(),
        );
        body.extend_from_slice(bytes);
        body.extend(b"\r\n");
    }
    body.extend(format!("--{boundary}--\r\n").bytes());
    body
}

/// A multipart request to `url` with `boundary`.
pub fn upload(url: &str, boundary: &str, body: Vec<u8>) -> HttpRequest {
    HttpRequest::new("POST", url)
        .with_header("content-type", &format!("multipart/form-data; boundary={boundary}"))
        .with_body(body)
}

/// Runs every case and returns the names of those that failed.
pub fn failing(cases: &[lugos_testing::ContractCase]) -> Vec<String> {
    cases
        .iter()
        .filter(|case| futures::executor::block_on(case.run()).is_err())
        .map(|case| case.name.clone())
        .collect()
}

/// Runs the case named `name` of `cases`, which must exist.
pub fn run_case(cases: &[lugos_testing::ContractCase], name: &str) -> Result<(), String> {
    let case = cases.iter().find(|case| case.name == name).expect("the case exists");
    futures::executor::block_on(case.run())
}

/// A future that is pending once, then ready: it lets another future run in between.
pub struct YieldOnce(bool);

pub fn yield_once() -> YieldOnce {
    YieldOnce(false)
}

impl std::future::Future for YieldOnce {
    type Output = ();
    fn poll(
        mut self: std::pin::Pin<&mut Self>,
        cx: &mut std::task::Context<'_>,
    ) -> std::task::Poll<()> {
        if self.0 {
            return std::task::Poll::Ready(());
        }
        self.0 = true;
        cx.waker().wake_by_ref();
        std::task::Poll::Pending
    }
}

use lugos_core::{
    Acquired, ConversationExchange, ConversationStore, Created, Lease, RecordLease, RunRecord,
    RunStatus, RunStore, RunWrite, Written,
};
use std::collections::BTreeMap;

/// The rule a planted run store breaks; `None` follows every rule of the port.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Plant {
    None,
    CreateOverwrites,
    AcquireIgnoresLiveLease,
    AcquireIgnoresStaleVersion,
    AcquireEnded,
    AcquireKeepsVersion,
    WriteIgnoresFencing,
    WriteChangesEnded,
    AppendsEntries,
    DropsOutcome,
    DropsAttempt,
    ReadsModifiesWrites,
    /// Treats a lease as live until strictly after its expiry.
    StrictExpiry,
}

/// The eleven planted stores of FR-RS1, by the rule they break.
pub const PLANTS: [Plant; 11] = [
    Plant::CreateOverwrites,
    Plant::AcquireIgnoresLiveLease,
    Plant::AcquireIgnoresStaleVersion,
    Plant::AcquireEnded,
    Plant::AcquireKeepsVersion,
    Plant::WriteIgnoresFencing,
    Plant::WriteChangesEnded,
    Plant::AppendsEntries,
    Plant::DropsOutcome,
    Plant::DropsAttempt,
    Plant::ReadsModifiesWrites,
];

/// A run store over a map, as an application could write one; it copies what it stores and
/// returns. With a plant, it breaks that one rule.
pub struct MapRunStore {
    records: Mutex<BTreeMap<String, RunRecord>>,
    plant: Plant,
}

impl MapRunStore {
    pub fn new(plant: Plant) -> Self {
        Self { records: Mutex::default(), plant }
    }

    fn get(&self, run_id: &str) -> Option<RunRecord> {
        self.records.lock().expect("lock").get(run_id).cloned()
    }

    fn set(&self, record: RunRecord) {
        self.records.lock().expect("lock").insert(record.run_id.clone(), record);
    }
}

impl RunStore for MapRunStore {
    fn create(&self, record: RunRecord) -> BoxFuture<'_, Result<Created, BoxError>> {
        async move {
            if self.get(&record.run_id).is_some() && self.plant != Plant::CreateOverwrites {
                return Ok(Created::Conflict);
            }
            self.set(record);
            Ok(Created::Ok)
        }
        .boxed()
    }

    fn load<'a>(&'a self, run_id: &'a str) -> BoxFuture<'a, Result<Option<RunRecord>, BoxError>> {
        async move { Ok(self.get(run_id)) }.boxed()
    }

    fn acquire<'a>(
        &'a self,
        run_id: &'a str,
        version: u64,
        lease: RecordLease,
        now: u64,
    ) -> BoxFuture<'a, Result<Acquired, BoxError>> {
        async move {
            let Some(mut record) = self.get(run_id) else { return Ok(Acquired::Missing) };
            if self.plant == Plant::AcquireEnded && record.status == RunStatus::Ended {
                record.status = RunStatus::Interrupted;
            }
            let version = if self.plant == Plant::AcquireIgnoresStaleVersion {
                record.version
            } else {
                version
            };
            let now = match self.plant {
                Plant::AcquireIgnoresLiveLease => u64::MAX,
                Plant::StrictExpiry => now.saturating_sub(1),
                _ => now,
            };
            let free = record.lease.as_ref().is_none_or(|held| held.expires_at <= now);
            if record.version != version || record.status == RunStatus::Ended || !free {
                return Ok(Acquired::Conflict(record));
            }
            record.version =
                if self.plant == Plant::AcquireKeepsVersion { version } else { version + 1 };
            record.lease = Some(lease);
            record.status = RunStatus::Running;
            self.set(record.clone());
            Ok(Acquired::Ok(record))
        }
        .boxed()
    }

    fn write<'a>(
        &'a self,
        run_id: &'a str,
        lease: Lease,
        update: RunWrite,
    ) -> BoxFuture<'a, Result<Written, BoxError>> {
        async move {
            let read = self.get(run_id);
            if self.plant == Plant::ReadsModifiesWrites {
                yield_once().await;
            }
            let Some(mut record) = read else { return Ok(Written::Lost) };
            let (owner, version) = if self.plant == Plant::WriteIgnoresFencing {
                (
                    record.lease.as_ref().map_or(lease.owner.clone(), |held| held.owner.clone()),
                    record.version,
                )
            } else {
                (lease.owner.clone(), lease.version)
            };
            if record.lease.as_ref().is_none_or(|held| held.owner != owner)
                || record.version != version
            {
                return Ok(Written::Lost);
            }
            if record.status == RunStatus::Ended && self.plant != Plant::WriteChangesEnded {
                return Ok(Written::Lost);
            }
            let RunWrite { state, status, end, entry, expires_at, .. } = update;
            record.state = state.unwrap_or(record.state);
            record.status = status.unwrap_or(record.status);
            record.end = end.or(record.end);
            if let Some(mut entry) = entry {
                match self.plant {
                    Plant::DropsOutcome => entry.outcome = None,
                    Plant::DropsAttempt => entry.attempt = None,
                    Plant::AppendsEntries => {}
                    _ => record.journal.retain(|held| held.key != entry.key),
                }
                record.journal.push(entry);
            }
            record.lease = expires_at.map(|expires_at| RecordLease { owner, expires_at });
            self.set(record);
            Ok(Written::Ok)
        }
        .boxed()
    }
}

/// How a planted conversation store misbehaves; `None` follows every rule.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Conversations {
    None,
    IgnoresLast,
    Reversed,
    MixesIds,
    AppendsDuplicates,
}

/// A conversation store over a map, one list per id; with a plant, it breaks that one rule.
pub struct MapConversationStore {
    lists: Mutex<BTreeMap<String, Vec<ConversationExchange>>>,
    plant: Conversations,
}

impl MapConversationStore {
    pub fn new(plant: Conversations) -> Self {
        Self { lists: Mutex::default(), plant }
    }
}

impl ConversationStore for MapConversationStore {
    fn load<'a>(
        &'a self,
        conversation_id: &'a str,
        last: usize,
    ) -> BoxFuture<'a, Result<Vec<ConversationExchange>, BoxError>> {
        async move {
            let id = if self.plant == Conversations::MixesIds { "" } else { conversation_id };
            let list = self.lists.lock().expect("lock").get(id).cloned().unwrap_or_default();
            let last = if self.plant == Conversations::IgnoresLast { usize::MAX } else { last };
            let mut kept = list[list.len().saturating_sub(last)..].to_vec();
            if self.plant == Conversations::Reversed {
                kept.reverse();
            }
            Ok(kept)
        }
        .boxed()
    }

    fn append<'a>(
        &'a self,
        conversation_id: &'a str,
        exchange: ConversationExchange,
    ) -> BoxFuture<'a, Result<(), BoxError>> {
        async move {
            let id = if self.plant == Conversations::MixesIds { "" } else { conversation_id };
            let mut lists = self.lists.lock().expect("lock");
            let list = lists.entry(id.to_owned()).or_default();
            let retried = list.iter().any(|held| held.run_id == exchange.run_id);
            if !retried || self.plant == Conversations::AppendsDuplicates {
                list.push(exchange);
            }
            Ok(())
        }
        .boxed()
    }
}

/// A `read` tool that records each input it runs with and returns `output`.
pub struct RecordingTool {
    spec: lugos_core::ToolSpec,
    output: serde_json::Value,
    /// The inputs it ran with, in order.
    pub inputs: Mutex<Vec<serde_json::Value>>,
}

impl RecordingTool {
    pub fn new(
        name: &str,
        description: &str,
        schema: serde_json::Value,
        output: serde_json::Value,
    ) -> Self {
        let input_schema = schema.as_object().cloned().expect("an object schema");
        let spec = lugos_core::ToolSpec {
            name: name.to_owned(),
            description: description.to_owned(),
            input_schema,
        };
        Self { spec, output, inputs: Mutex::default() }
    }
}

impl lugos_core::Tool for RecordingTool {
    fn spec(&self) -> lugos_core::ToolSpec {
        self.spec.clone()
    }

    fn effect(&self) -> lugos_core::Effect {
        lugos_core::Effect::Read
    }

    fn execute(
        &self,
        input: serde_json::Value,
        _: lugos_core::ToolContext,
    ) -> BoxFuture<'static, Result<lugos_core::ToolOutput, BoxError>> {
        self.inputs.lock().expect("unpoisoned").push(input);
        futures::future::ready(Ok(lugos_core::ToolOutput::Value(self.output.clone()))).boxed()
    }
}
