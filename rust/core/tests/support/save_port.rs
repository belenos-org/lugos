// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! A save port double, as the reference's `test/support/save-port.ts`: it records each save with
//! the number of events the test consumed before it, and answers `Ok`, `Lost`, an error or never
//! at a chosen save. A Rust port cannot throw: `Reject` and `Throw` are both an error.

use futures::FutureExt;
use futures::future::{self, BoxFuture};
use futures::stream::{Stream, StreamExt};
use lugos_core::{AgentEvent, BoxError, JournalEntry, Save, SavePort, Written};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

/// How the double answers a save.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SaveAnswer {
    Ok,
    Lost,
    Reject,
    Throw,
    Never,
}

/// Decides each save's answer from the save and its index.
pub type Answer = Box<dyn Fn(&Save, usize) -> SaveAnswer + Send + Sync>;

/// The double.
pub struct SavePortDouble {
    journal: Vec<JournalEntry>,
    answer: Option<Answer>,
    /// The shared log: `save:<point>`, with `:<key>` for a journal entry.
    pub log: Option<Arc<Mutex<Vec<String>>>>,
    /// Each save, with the number of events consumed through `collect` before it was made.
    pub saves: Mutex<Vec<(Save, usize)>>,
    yielded: AtomicUsize,
}

/// The save point of a save, as the reference names it.
pub fn point(save: &Save) -> String {
    match save {
        Save::Checkpoint { point, .. } => serde_json::to_value(point)
            .ok()
            .and_then(|v| v.as_str().map(str::to_owned))
            .unwrap_or_default(),
        Save::Interrupt { .. } => "interrupt".to_owned(),
        Save::Begin { .. } => "begin".to_owned(),
        Save::Settle { .. } => "settle".to_owned(),
        Save::End { .. } => "end".to_owned(),
        _ => "unknown".to_owned(),
    }
}

/// A double that answers `Ok` to every save, with an empty journal.
pub fn save_port() -> SavePortDouble {
    SavePortDouble {
        journal: Vec::new(),
        answer: None,
        log: None,
        saves: Mutex::new(Vec::new()),
        yielded: AtomicUsize::new(0),
    }
}

impl SavePortDouble {
    /// The same double, answering each save with `answer`.
    pub fn answering(
        mut self,
        answer: impl Fn(&Save, usize) -> SaveAnswer + Send + Sync + 'static,
    ) -> Self {
        self.answer = Some(Box::new(answer));
        self
    }

    /// The same double, starting with `journal`.
    pub fn with_journal(mut self, journal: Vec<JournalEntry>) -> Self {
        self.journal = journal;
        self
    }

    /// The same double, logging into `log`.
    pub fn logging(mut self, log: Arc<Mutex<Vec<String>>>) -> Self {
        self.log = Some(log);
        self
    }

    /// The saves made so far.
    pub fn saved(&self) -> Vec<Save> {
        self.saves.lock().expect("unpoisoned").iter().map(|(save, _)| save.clone()).collect()
    }

    /// Consumes a run's events, counting them for `saves`.
    pub async fn collect(
        &self,
        mut events: impl Stream<Item = AgentEvent> + Unpin,
    ) -> Vec<AgentEvent> {
        let mut seen = Vec::new();
        while let Some(event) = events.next().await {
            seen.push(event);
            self.yielded.fetch_add(1, Ordering::SeqCst);
        }
        seen
    }
}

impl SavePort for SavePortDouble {
    fn journal(&self) -> &[JournalEntry] {
        &self.journal
    }

    fn save(&self, save: Save) -> BoxFuture<'_, Result<Written, BoxError>> {
        let mut saves = self.saves.lock().expect("unpoisoned");
        let answer =
            self.answer.as_ref().map_or(SaveAnswer::Ok, |answer| answer(&save, saves.len()));
        if let Some(log) = &self.log {
            let key = match &save {
                Save::Begin { entry } | Save::Settle { entry } => format!(":{}", entry.key),
                _ => String::new(),
            };
            log.lock().expect("unpoisoned").push(format!("save:{}{key}", point(&save)));
        }
        saves.push((save, self.yielded.load(Ordering::SeqCst)));
        match answer {
            SaveAnswer::Ok => future::ready(Ok(Written::Ok)).boxed(),
            SaveAnswer::Lost => future::ready(Ok(Written::Lost)).boxed(),
            SaveAnswer::Reject | SaveAnswer::Throw => {
                future::ready(Err("the run store is down".into())).boxed()
            }
            SaveAnswer::Never => future::pending().boxed(),
        }
    }
}
