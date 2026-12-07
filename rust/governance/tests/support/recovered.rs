// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! A durable run killed after its reply save point, then recovered, interrupted and resumed
//! through a desk, as the reference's `recoveredRun` of `test/support/runs.ts`.

use super::{DAY, LEASE_MS, MovableClock, RunWorld, asked, call_turn, from_json, interrupts};
use super::{scripted, text_turn, write_tool};
use futures::executor::{LocalPool, block_on};
use futures::future::{self, BoxFuture};
use futures::task::LocalSpawnExt;
use futures::{FutureExt, StreamExt};
use lugos_core::{
    BoxError, CheckpointPoint, Conversation, JournalEntry, RunOptions, RunResult, Save, SavePort,
    Written,
};
use lugos_hitl::{DeskOptions, DurableRuns, RecordOptions, ResumeReadiness, create_approvals};
use lugos_testing::sequential_ids;
use serde_json::json;
use std::sync::Arc;

/// A save port that never settles once it has written the reply checkpoint: the process dies.
struct KilledAfterReply(Arc<dyn SavePort>);

impl SavePort for KilledAfterReply {
    fn journal(&self) -> &[JournalEntry] {
        self.0.journal()
    }

    fn save(&self, save: Save) -> BoxFuture<'_, Result<Written, BoxError>> {
        let reply = matches!(save, Save::Checkpoint { point: CheckpointPoint::Reply, .. });
        async move {
            let written = self.0.save(save).await?;
            if reply {
                future::pending::<()>().await;
            }
            Ok(written)
        }
        .boxed()
    }
}

/// The result of run `run-1`, which calls `send` with `input`, killed after its reply save point
/// on `world`'s stores, recovered once its lease expires, interrupted, approved and resumed.
pub fn recovered_run(world: &RunWorld, clock: &Arc<MovableClock>, input: &str) -> RunResult {
    let mut options = DeskOptions::new(Arc::clone(&world.approvals), Arc::clone(&world.clock));
    options.runs = Some(DurableRuns {
        store: Arc::clone(&world.runs),
        ids: Arc::new(sequential_ids("lease-")),
        lease_ms: LEASE_MS,
    });
    let desk = create_approvals(options).expect("a desk");
    let tools = || vec![write_tool("send")];
    let conversation = |id: Option<&str>| {
        Some(Conversation::new(Arc::clone(&world.conversations), id.map(str::to_owned)))
    };
    let dying =
        scripted(tools(), vec![call_turn(&["send"], "{}")], world.clock.clone(), "run-", vec![]);
    let mut run = RunOptions::default();
    run.durable = Some(Arc::new(KilledAfterReply(desk.durable_run().expect("durable"))));
    run.conversation = conversation(Some("c1"));
    let events = dying.run(input, run).expect("runs");
    let mut pool = LocalPool::new();
    pool.spawner().spawn_local(events.for_each(|_| future::ready(()))).expect("spawned");
    pool.run_until_stalled();
    drop(pool);

    block_on(async {
        let stranded = world.runs.load("run-1").await.expect("loaded").expect("stranded");
        clock.set(stranded.lease.expect("a lease").expires_at);
        let ResumeReadiness::Ready { resume, approvals, durable, .. } =
            desk.resume_options("run-1", None).await.expect("read")
        else {
            panic!("not recovered")
        };
        let mut run = RunOptions::default();
        run.durable = durable;
        run.conversation = conversation(None);
        let recovering = scripted(tools(), vec![], world.clock.clone(), "p2-", vec![]);
        let handle = recovering.resume(&resume, approvals, run).expect("resumes");
        let asked_events = interrupts(&handle.collect::<Vec<_>>().await);
        desk.record(&asked_events, &RecordOptions::new(["ana"], DAY)).await.expect("recorded");
        let (request_id, _) = asked(&asked_events[0]);
        let answer = from_json(json!({ "actor": "ana", "answer": "approved" }));
        desk.answer(&request_id, answer).await.expect("answered");
        let ResumeReadiness::Ready { resume, approvals, durable, .. } =
            desk.resume_options("run-1", None).await.expect("read")
        else {
            panic!("not ready")
        };
        let mut run = RunOptions::default();
        run.durable = durable;
        run.conversation = conversation(None);
        let last = scripted(tools(), vec![text_turn("Sent.")], world.clock.clone(), "p3-", vec![]);
        last.resume(&resume, approvals, run).expect("resumes").result().await
    })
}
