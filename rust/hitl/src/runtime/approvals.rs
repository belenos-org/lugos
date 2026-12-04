// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Approval requests over an `ApprovalStore` (ADR 0004, section 4): the store compares and sets
//! versions, and this module owns idempotency, expiry and the single resume of a run. With `runs`
//! (ADR 0008, section 8), run state lives in a `RunStore` under leases instead.

use crate::domain::requests::{
    AnswerInput, AnswerOutcome, RecordOptions, answers_for, decide_answer, interrupts_of,
    new_records, read_at, records_for, resumable_by,
};
use crate::runtime::save_port::StorePort;
use lugos_core::{
    Acquired, AgentEvent, ApprovalRecord, ApprovalStatus, ApprovalStore, ApprovalWrite, Approvals,
    BoxError, Clock, IdGen, JournalEntry, Lease, LugosError, RecordLease, RunClaim, RunEnd,
    RunRecord, RunStatus, RunStore, RunWrite, SavePort, SerializedRunState,
};
use std::sync::{Arc, Mutex};

/// What [`ApprovalDesk::resume_options`] returns; `Ready` means this caller claimed the run, at
/// `version`, which [`ApprovalDesk::release`] takes. A desk with runs also gives `durable`, the save
/// port of the resumed run, and the answers `Unrecorded` (the interrupt events of a run whose
/// requests have no approval record yet) and `Ended` (the run's stored end).
#[derive(Clone)]
#[non_exhaustive]
pub enum ResumeReadiness {
    /// Every request is answered and this caller claimed the run at `version`.
    Ready {
        /// The state to resume.
        resume: SerializedRunState,
        /// The answers to resume with.
        approvals: Approvals,
        /// The claimed version, which `release` takes.
        version: u64,
        /// The save port of the resumed run, for a desk with runs.
        durable: Option<Arc<dyn SavePort>>,
    },
    /// Requests still pending.
    Pending {
        /// The pending records.
        pending: Vec<ApprovalRecord>,
    },
    /// Another resume claimed the run.
    Claimed,
    /// No such run, or a run of another agent.
    Missing,
    /// The run's requests have no approval record yet: its interrupt events, to record.
    Unrecorded {
        /// The interrupt events.
        requests: Vec<AgentEvent>,
    },
    /// The run ended.
    Ended {
        /// How.
        end: RunEnd,
    },
}

/// Where a desk keeps durable runs: a run store, the lease owners' ids and the lease length.
#[derive(Clone)]
pub struct DurableRuns {
    /// The run store.
    pub store: Arc<dyn RunStore>,
    /// The lease owners' ids.
    pub ids: Arc<dyn IdGen>,
    /// The lease length, milliseconds.
    pub lease_ms: u64,
}

/// What a desk is made of: start from [`DeskOptions::new`] and assign `runs` for durable runs.
/// Every time comes from `clock`.
#[derive(Clone)]
#[non_exhaustive]
pub struct DeskOptions {
    /// The approval store.
    pub store: Arc<dyn ApprovalStore>,
    /// The clock.
    pub clock: Arc<dyn Clock>,
    /// The durable runs.
    pub runs: Option<DurableRuns>,
}

impl DeskOptions {
    /// A desk over `store` and `clock`, without runs.
    pub fn new(store: Arc<dyn ApprovalStore>, clock: Arc<dyn Clock>) -> Self {
        Self { store, clock, runs: None }
    }
}

/// Records, answers, queues and resumes approval requests. Every time comes from its clock.
pub struct ApprovalDesk {
    store: Arc<dyn ApprovalStore>,
    clock: Arc<dyn Clock>,
    runs: Option<DurableRuns>,
}

/// Returns a desk over the options' store and clock. It performs no I/O and starts nothing.
///
/// # Errors
///
/// A `config_invalid` error for runs whose lease length is 0.
pub fn create_approvals(options: DeskOptions) -> Result<ApprovalDesk, LugosError> {
    let DeskOptions { store, clock, runs } = options;
    if runs.as_ref().is_some_and(|runs| runs.lease_ms == 0) {
        return Err(LugosError::config("runs needs a positive leaseMs, not 0"));
    }
    Ok(ApprovalDesk { store, clock, runs })
}

impl ApprovalDesk {
    /// The save port of a new run, to pass as `durable` to `agent.run`; one port per run.
    ///
    /// # Errors
    ///
    /// A `config_invalid` error for a desk created without runs.
    pub fn durable_run(&self) -> Result<Arc<dyn SavePort>, LugosError> {
        let runs = self
            .runs
            .as_ref()
            .ok_or_else(|| LugosError::config("durable_run needs a desk created with runs"))?;
        Ok(self.port(runs, runs.ids.next_id(), 0, Vec::new(), None))
    }

    fn port(
        &self,
        runs: &DurableRuns,
        owner: String,
        version: u64,
        journal: Vec<JournalEntry>,
        run_id: Option<String>,
    ) -> Arc<dyn SavePort> {
        Arc::new(StorePort {
            store: Arc::clone(&runs.store),
            lease_ms: runs.lease_ms,
            clock: Arc::clone(&self.clock),
            owner,
            version,
            journal,
            run_id: Mutex::new(run_id),
        })
    }

    /// The request records of a run's requests as read now; see `records_for`.
    async fn records_of(
        &self,
        run_id: &str,
        state: &SerializedRunState,
    ) -> Result<Vec<Option<ApprovalRecord>>, BoxError> {
        let mut stored = Vec::with_capacity(state.approvals.len());
        for request in &state.approvals {
            stored.push(self.store.get(&request.request_id).await?);
        }
        let now = self.clock.now();
        let read = stored.into_iter().map(|record| record.map(|record| read_at(record, now)));
        Ok(records_for(run_id, &state.approvals, read.collect()))
    }

    /// Stores the requests of a run's `interrupt` events, pending, and the run's latest state
    /// once. Returns one write per request: `Conflict` when its request id was already stored.
    ///
    /// # Errors
    ///
    /// A `config_invalid` error for the interrupts of two runs, a time to live of 0, or an
    /// elicitation recorded without `asker`; the store's error.
    pub async fn record(
        &self,
        events: &[AgentEvent],
        options: &RecordOptions,
    ) -> Result<Vec<ApprovalWrite>, BoxError> {
        let interrupts = interrupts_of(events)?;
        if let (Some(runs), Some((_, state))) = (&self.runs, interrupts.first()) {
            if runs.store.load(&state.run_id).await?.is_none() {
                let message = format!("run {} has no run record: run it durable", state.run_id);
                return Err(LugosError::config(message).into());
            }
        }
        let mut writes = Vec::new();
        for record in new_records(&interrupts, options, self.clock.now())? {
            writes.push(self.store.put(record).await?);
        }
        if let (None, Some((_, state))) = (&self.runs, interrupts.first()) {
            let stored = self.store.load_run(&state.run_id).await?;
            if stored.is_none_or(|stored| stored.state != **state) {
                self.store.save_run(&state.run_id, (*state).clone()).await?;
            }
        }
        Ok(writes)
    }

    /// The record as read now, so an overdue pending request reads as `Expired`.
    ///
    /// # Errors
    ///
    /// The store's error.
    pub async fn get(&self, request_id: &str) -> Result<Option<ApprovalRecord>, BoxError> {
        let record = self.store.get(request_id).await?;
        Ok(record.map(|record| read_at(record, self.clock.now())))
    }

    /// Answers a pending request; repeating the same answer returns the same record. An
    /// elicitation is answered only by its asker, else `Forbidden`, approved with `content` its
    /// form accepts (stored with `action: accept`) or denied, possibly with MCP's `action`. Other
    /// requests take neither `content` nor `action`. An answer that does not fit is `Invalid`.
    ///
    /// # Errors
    ///
    /// The store's error.
    pub async fn answer(
        &self,
        request_id: &str,
        input: AnswerInput,
    ) -> Result<AnswerOutcome, BoxError> {
        let Some(stored) = self.store.get(request_id).await? else {
            return Ok(AnswerOutcome::Missing);
        };
        let now = self.clock.now();
        let version = stored.version;
        let update = match decide_answer(read_at(stored, now), &input, now) {
            Ok(update) => update,
            Err(outcome) => return Ok(outcome),
        };
        match self.store.answer(request_id, version, update).await? {
            None => Ok(AnswerOutcome::Missing),
            Some(ApprovalWrite::Ok(record)) => Ok(AnswerOutcome::Ok { record }),
            // Another answer won the race: the same answer is a repeat, any other a conflict.
            Some(ApprovalWrite::Conflict(record)) => {
                match decide_answer(read_at(record.clone(), now), &input, now) {
                    Ok(_) => Ok(AnswerOutcome::Conflict { record }),
                    Err(outcome) => Ok(outcome),
                }
            }
        }
    }

    /// The options to resume the run with once every request of its latest state is answered.
    /// With `agent`, a run that another agent recorded reads as `Missing` and stays unclaimed.
    ///
    /// # Errors
    ///
    /// The store's error.
    pub async fn resume_options(
        &self,
        run_id: &str,
        agent: Option<&str>,
    ) -> Result<ResumeReadiness, BoxError> {
        if let Some(runs) = &self.runs {
            return self.durable_resume(runs, run_id, agent).await;
        }
        let run = match self.store.load_run(run_id).await? {
            Some(run) if resumable_by(&run.state, agent) => run,
            _ => return Ok(ResumeReadiness::Missing),
        };
        if run.claimed {
            return Ok(ResumeReadiness::Claimed);
        }
        let records = self.records_of(run_id, &run.state).await?;
        let approvals = match answers_for(&run.state.approvals, &records) {
            Ok(approvals) => approvals,
            Err(pending) => return Ok(ResumeReadiness::Pending { pending }),
        };
        match self.store.claim_run(run_id, run.version).await? {
            RunClaim::Ok(claimed) => Ok(ResumeReadiness::Ready {
                resume: claimed.state,
                approvals,
                version: claimed.version,
                durable: None,
            }),
            _ => Ok(ResumeReadiness::Claimed),
        }
    }

    /// Gives up a claim that `resume_options` took at `version` and whose run could not start:
    /// when the run is still claimed at that version, saves its state again, unclaimed. The
    /// answers stay.
    ///
    /// # Errors
    ///
    /// The store's error.
    pub async fn release(&self, run_id: &str, version: u64) -> Result<(), BoxError> {
        if let Some(runs) = &self.runs {
            let Some(record) = runs.store.load(run_id).await? else { return Ok(()) };
            let Some(held) = record.lease.filter(|_| record.version == version) else {
                return Ok(());
            };
            let mut write = RunWrite::default();
            // A run that never checkpointed stays interrupted; a recovered one keeps running.
            if record.state.saved.is_none() {
                write.status = Some(RunStatus::Interrupted);
            }
            let lease = Lease { owner: held.owner, version, expires_at: held.expires_at };
            runs.store.write(run_id, lease, write).await?;
            return Ok(());
        }
        let run = self.store.load_run(run_id).await?;
        if let Some(run) = run.filter(|run| run.claimed && run.version == version) {
            self.store.save_run(run_id, run.state).await?;
        }
        Ok(())
    }

    /// The name of the agent whose state the store holds for the run; `None` for none.
    ///
    /// # Errors
    ///
    /// The store's error.
    pub async fn run_agent(&self, run_id: &str) -> Result<Option<String>, BoxError> {
        if let Some(runs) = &self.runs {
            return Ok(runs.store.load(run_id).await?.map(|record| record.state.agent));
        }
        Ok(self.store.load_run(run_id).await?.map(|run| run.state.agent))
    }

    /// The assignee's pending requests, by creation time; expired ones are left out.
    ///
    /// # Errors
    ///
    /// The store's error.
    pub async fn queue(&self, assignee: &str) -> Result<Vec<ApprovalRecord>, BoxError> {
        let now = self.clock.now();
        let pending = self.store.pending_for(Some(assignee)).await?;
        Ok(pending
            .into_iter()
            .filter(|record| read_at(record.clone(), now).status == ApprovalStatus::Pending)
            .collect())
    }

    /// `resume_options` for a desk with runs: the run store decides, under leases.
    async fn durable_resume(
        &self,
        runs: &DurableRuns,
        run_id: &str,
        agent: Option<&str>,
    ) -> Result<ResumeReadiness, BoxError> {
        let record = match runs.store.load(run_id).await? {
            Some(record) if resumable_by(&record.state, agent) => record,
            _ => return Ok(ResumeReadiness::Missing),
        };
        if let (RunStatus::Ended, Some(end)) = (record.status, &record.end) {
            return Ok(ResumeReadiness::Ended { end: end.clone() });
        }
        let now = self.clock.now();
        if record.lease.as_ref().is_some_and(|lease| now < lease.expires_at) {
            return Ok(ResumeReadiness::Claimed);
        }
        let state = &record.state;
        let records = self.records_of(run_id, state).await?;
        if records.iter().any(Option::is_none) {
            let requests = state
                .approvals
                .iter()
                .map(|request| AgentEvent::Interrupt {
                    request: request.clone(),
                    state: Box::new(state.clone()),
                })
                .collect();
            return Ok(ResumeReadiness::Unrecorded { requests });
        }
        let approvals = match answers_for(&state.approvals, &records) {
            Ok(approvals) => approvals,
            Err(pending) => return Ok(ResumeReadiness::Pending { pending }),
        };
        let owner = runs.ids.next_id();
        let lease =
            RecordLease { owner: owner.clone(), expires_at: now.saturating_add(runs.lease_ms) };
        let Acquired::Ok(acquired) = runs.store.acquire(run_id, record.version, lease, now).await?
        else {
            return Ok(ResumeReadiness::Claimed);
        };
        let RunRecord { state, version, journal, .. } = acquired;
        let durable = self.port(runs, owner, version, journal, Some(run_id.to_owned()));
        Ok(ResumeReadiness::Ready { resume: state, approvals, version, durable: Some(durable) })
    }
}
