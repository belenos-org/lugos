// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/governance/test/acceptance/stores.test.ts
//!
//! FR-GOV9 to FR-GOV12, FR-GOV24 and FR-GOV29's rejections (ADR 0017, sections 2 to 4 and 6):
//! the managed store types, scoped views, `forget`, audited stores and the deletion order.
//! FR-GOV9's type tests are trait bounds and coercions (divergence D-40).

mod support;

use futures::executor::block_on;
use futures::future::BoxFuture;
use lugos_core::{
    ApprovalStore, BoxError, Clock, ConversationStore, ErrorCode, LugosError, RunInput, RunStore,
};
use lugos_governance::{
    EncryptOptions, ForgetStores, Forgotten, ManagedConversationStoreShape, RunStoreView,
    ScopedLifecycle, audited, encrypted, forget, scoped,
};
use lugos_hitl::{
    Deleted, LifecycleShape, ListQueryShape, ManagedApprovalStoreShape, ManagedRunStoreShape,
    MemoryApprovalStore, MemoryRunStore, Page, PruneQueryShape, ScopeShape,
};
use lugos_testing::{
    approval_store_contract, conversation_store_contract, run_store_contract, seeded_random,
};
use serde_json::{Value, json};
use std::collections::{BTreeMap, HashMap};
use std::sync::{Arc, Mutex};
use support::keys::Broken;
use support::{
    Conversations, DAY, LEASE_MS, MovableClock, RunWorld, Stores, approved_run, asked, call_turn,
    collect, ended, exchange, fixed, from_json, interrupts, keeping, listed, listed_with,
    memory_stores, recording, scripted, state, subject, write_tool,
};

fn ids(summaries: &[lugos_hitl::SummaryShape]) -> Vec<String> {
    let mut ids: Vec<String> = summaries.iter().map(|summary| summary.id.clone()).collect();
    ids.sort();
    ids
}

fn tenant_a() -> ScopeShape {
    ScopeShape::tenant("A")
}

/// The views of `stores` bound to `scope`, as core stores, on `clock`.
fn views(stores: &Stores, scope: &ScopeShape, clock: Arc<dyn Clock>) -> RunWorld {
    RunWorld {
        runs: Arc::new(scoped(Arc::clone(&stores.runs), scope.clone())),
        approvals: Arc::new(scoped(Arc::clone(&stores.approvals), scope.clone())),
        conversations: Arc::new(scoped(Arc::clone(&stores.conversations), scope.clone())),
        clock,
    }
}

fn is_run_store<T: ManagedRunStoreShape + RunStore>() {}
fn is_approval_store<T: ManagedApprovalStoreShape + ApprovalStore>() {}
fn is_conversation_store<T: ManagedConversationStoreShape + ConversationStore>() {}

/// FR-GOV9: given type tests in @lugos/governance, when they compile, then the memory stores are
/// managed stores and core stores, each managed type fits its lifecycle contract, and a view
/// refuses a scope argument and is refused by scoped
#[test]
fn managed_store_types() {
    is_run_store::<lugos_hitl::MemoryRunStore>();
    is_approval_store::<lugos_hitl::MemoryApprovalStore>();
    is_conversation_store::<Conversations>();
    // A view goes where a core store goes; its methods take no scope, and `scoped` takes only the
    // three managed store types, so a view cannot be scoped again: the compiler refuses both.
    let stores = memory_stores(fixed(0));
    let view: RunStoreView = scoped(Arc::clone(&stores.runs), tenant_a());
    let _: Arc<dyn RunStore> = Arc::new(view);
    let _: Arc<dyn ApprovalStore> = Arc::new(scoped(stores.approvals, tenant_a()));
    let _: Arc<dyn ConversationStore> = Arc::new(scoped(stores.conversations, tenant_a()));
    // `encrypted` over stores whose slots hold JSON gives the managed stores of the core types;
    // its bound is `LifecycleShape`, which a view does not implement: a view cannot be encrypted.
    let keys = EncryptOptions::new(Arc::new(Broken));
    let runs = Arc::new(MemoryRunStore::<Value>::managed(fixed(0)));
    let approvals = Arc::new(MemoryApprovalStore::<Value, Value>::managed(fixed(0)));
    let runs = encrypted(runs as Arc<dyn ManagedRunStoreShape<Value>>, keys.clone());
    let _: Arc<dyn ManagedRunStoreShape> = Arc::new(runs);
    let approvals = encrypted(approvals as Arc<dyn ManagedApprovalStoreShape<Value, Value>>, keys);
    let _: Arc<dyn ManagedApprovalStoreShape> = Arc::new(approvals);
}

/// FR-GOV10: given scoped views of tenant A with labels subject u1 over a memory store of each
/// kind, and 200 seeded interleavings over views of A, B, C and the unscoped store, when the
/// store contracts run against the views, a durable run with an approval goes through them, and
/// the interleavings run, then every case passes, the run, its approvals and its exchange are in
/// tenant A with the labels, and each tenant matches its own model
#[test]
fn scoped_views() {
    let scope = subject("A", "u1");
    let clock: Arc<dyn Clock> = fixed(0);
    let (runs, approvals, talks) = {
        let (scope, clock) = (scope.clone(), Arc::clone(&clock));
        let (scope2, clock2) = (scope.clone(), Arc::clone(&clock));
        let (scope3, clock3) = (scope.clone(), Arc::clone(&clock));
        (
            run_store_contract(move || {
                scoped(memory_stores(Arc::clone(&clock)).runs, scope.clone())
            }),
            approval_store_contract(move || {
                scoped(memory_stores(Arc::clone(&clock2)).approvals, scope2.clone())
            }),
            conversation_store_contract(move || {
                scoped(memory_stores(Arc::clone(&clock3)).conversations, scope3.clone())
            }),
        )
    };
    for case in runs.iter().chain(&approvals).chain(&talks) {
        let outcome = block_on(case.run());
        assert_eq!(outcome, Ok(()), "{}", case.name);
    }

    let backing = memory_stores(MovableClock::new(1_000));
    let world = views(&backing, &scope, MovableClock::new(1_000));
    let (run_id, result) = approved_run(&world, "run-", "c1");
    assert_eq!(json!(result.stop_reason), json!("end"));
    let labels = BTreeMap::from([("subject".to_owned(), "u1".to_owned())]);
    let lifecycles: [&dyn LifecycleShape; 2] = [&*backing.lifecycles[0], &*backing.lifecycles[1]];
    for store in lifecycles {
        let found = listed(store, &tenant_a());
        assert_eq!(ids(&found), vec![run_id.clone()]);
        assert_eq!(found[0].labels, labels);
        assert!(listed(store, &ScopeShape::default()).is_empty());
    }
    let found = listed(&*backing.lifecycles[2], &tenant_a());
    assert_eq!((ids(&found), &found[0].labels), (vec!["c1".to_owned()], &labels));
    let unscoped = block_on(backing.conversations.load("c1", 10, &ScopeShape::default()));
    assert!(unscoped.expect("loaded").is_empty());

    interleavings();
}

/// A store whose deletes record its kind in `order` first.
struct Recorded<T: ?Sized> {
    kind: &'static str,
    store: Arc<T>,
    order: Arc<Mutex<Vec<&'static str>>>,
}

type Out<'a, T> = BoxFuture<'a, Result<T, BoxError>>;

impl<T: LifecycleShape + ?Sized> LifecycleShape for Recorded<T> {
    fn delete<'a>(&'a self, id: &'a str, scope: &'a ScopeShape) -> Out<'a, Deleted> {
        self.order.lock().expect("unpoisoned").push(self.kind);
        self.store.delete(id, scope)
    }

    fn prune<'a>(
        &'a self,
        query: &'a PruneQueryShape,
        scope: &'a ScopeShape,
    ) -> Out<'a, Vec<String>> {
        self.store.prune(query, scope)
    }

    fn list<'a>(&'a self, query: &'a ListQueryShape, scope: &'a ScopeShape) -> Out<'a, Page> {
        self.store.list(query, scope)
    }
}

fn forget_stores(backing: &Stores, order: &Arc<Mutex<Vec<&'static str>>>) -> ForgetStores {
    let order = Arc::clone(order);
    let mut stores = ForgetStores::default();
    stores.runs = Some(Arc::new(Recorded {
        kind: "run",
        store: Arc::clone(&backing.runs),
        order: Arc::clone(&order),
    }));
    stores.approvals = Some(Arc::new(Recorded {
        kind: "approval",
        store: Arc::clone(&backing.approvals),
        order: Arc::clone(&order),
    }));
    stores.conversations = Some(Arc::new(Recorded {
        kind: "conversation",
        store: Arc::clone(&backing.conversations),
        order,
    }));
    stores
}

fn labels(pairs: &[(&str, &str)]) -> BTreeMap<String, String> {
    pairs.iter().map(|(key, value)| ((*key).to_owned(), (*value).to_owned())).collect()
}

fn is_config(error: &BoxError) -> bool {
    error.downcast_ref::<LugosError>().is_some_and(|error| error.code == ErrorCode::ConfigInvalid)
}

/// FR-GOV11: given views of subjects u1 and u2 in tenant A and of u1 in tenant B, each with a
/// durable run, its approval and an exchange, and stores that record their deletes, when forget
/// runs for u1 in A, then with empty labels, then every record of u1 in A is gone, runs first,
/// the ids are returned per kind, the others are unchanged, and empty labels reject and delete
/// nothing
#[test]
fn forget_a_subject() {
    let clock = MovableClock::new(1_000);
    let order = Arc::new(Mutex::new(Vec::new()));
    let backing = memory_stores(clock.clone());
    let stores = forget_stores(&backing, &order);
    let mut run_ids = Vec::new();
    for (index, (tenant, who)) in [("A", "u1"), ("A", "u2"), ("B", "u1")].into_iter().enumerate() {
        let world = views(&backing, &subject(tenant, who), clock.clone());
        run_ids.push(approved_run(&world, &format!("run{index}-"), &format!("c-{who}")).0);
    }
    let others = || {
        let lifecycles: [&dyn LifecycleShape; 3] =
            [&*backing.lifecycles[0], &*backing.lifecycles[1], &*backing.lifecycles[2]];
        [("A", "u2"), ("B", "u1")]
            .iter()
            .flat_map(|(tenant, who)| {
                lifecycles.map(|store| {
                    json!(listed_with(store, &ScopeShape::tenant(tenant), &[("subject", who)]))
                })
            })
            .collect::<Vec<_>>()
    };
    let before = others();

    let forgotten =
        block_on(forget(&stores, &labels(&[("subject", "u1")]), &tenant_a())).expect("forgot");

    let expected: Forgotten = from_json(json!({
        "runs": [run_ids[0]], "approvals": [run_ids[0]], "conversations": ["c-u1"],
    }));
    assert_eq!(forgotten, expected);
    assert_eq!(*order.lock().expect("unpoisoned"), ["run", "approval", "conversation"]);
    let lifecycles: [&dyn LifecycleShape; 3] =
        [&*backing.lifecycles[0], &*backing.lifecycles[1], &*backing.lifecycles[2]];
    for store in lifecycles {
        assert!(listed_with(store, &tenant_a(), &[("subject", "u1")]).is_empty());
    }
    assert!(block_on(backing.runs.load(&run_ids[0], &tenant_a())).expect("loaded").is_none());
    assert_eq!(others(), before);

    for scope in [tenant_a(), ScopeShape::default()] {
        let refused = block_on(forget(&stores, &BTreeMap::new(), &scope)).expect_err("refused");
        assert!(is_config(&refused), "{refused}");
    }
    assert_eq!(*order.lock().expect("unpoisoned"), ["run", "approval", "conversation"]);
    assert_eq!(others(), before);
}

/// FR-GOV12: given audited stores of each kind under a view of tenant A, with a recording sink
/// and then a rejecting one, when delete, prune and every other method are called, then the sink
/// receives store.deleted ok then missing and store.pruned with its count and before, nothing
/// else, each method returns what the store returns, and a rejecting sink makes delete reject
/// with audit_failed after the deletion
#[test]
fn audited_stores() {
    let (mut options, kept) = keeping(fixed(500));
    options.actor = Some("ops".to_owned());
    let backing = memory_stores(fixed(100));
    let a = tenant_a();
    let runs = scoped(
        Arc::new(audited(Arc::clone(&backing.runs), options.clone()))
            as Arc<dyn ManagedRunStoreShape>,
        a.clone(),
    );
    let approvals = scoped(
        Arc::new(audited(Arc::clone(&backing.approvals), options.clone()))
            as Arc<dyn ManagedApprovalStoreShape>,
        a.clone(),
    );
    let talks = scoped(
        Arc::new(audited(Arc::clone(&backing.conversations), options.clone()))
            as Arc<dyn ManagedConversationStoreShape>,
        a.clone(),
    );
    block_on(async {
        for id in ["x", "y"] {
            assert_eq!(runs.create(ended(id, id)).await.expect("created"), lugos_core::Created::Ok);
            approvals.save_run(id, state(id, id)).await.expect("saved");
            ConversationStore::append(&talks, id, exchange(id, id, id)).await.expect("appended");
        }
        let json = |value: &dyn erased::Json| value.json();
        assert_eq!(
            json(&runs.load("y").await.expect("ok")),
            json(&backing.runs.load("y", &a).await.expect("ok"))
        );
        let stored = |found: Option<lugos_core::StoredRun>| found.map(|stored| json(&stored.state));
        assert_eq!(
            stored(approvals.load_run("y").await.expect("ok")),
            stored(backing.approvals.load_run("y", &a).await.expect("ok"))
        );
        assert!(approvals.for_run("y").await.expect("ok").is_empty());
        assert!(approvals.pending_for(None).await.expect("ok").is_empty());
        assert_eq!(
            ConversationStore::load(&talks, "y", 5).await.expect("ok"),
            backing.conversations.load("y", 5, &a).await.expect("ok")
        );
        let query = ListQueryShape::new(10);
        assert_eq!(
            json(&ScopedLifecycle::list(&runs, &query).await.expect("ok")),
            json(&backing.runs.list(&query, &a).await.expect("ok"))
        );
        assert!(support::entries(&kept).is_empty());

        let views: [(&str, &dyn ScopedLifecycle); 3] =
            [("run", &runs), ("approval", &approvals), ("conversation", &talks)];
        for (store, view) in views {
            support::clear(&kept);
            assert_eq!(view.delete("x").await.expect("ok"), Deleted::Ok);
            assert_eq!(view.delete("x").await.expect("ok"), Deleted::Missing);
            assert_eq!(
                view.prune(&PruneQueryShape::new(200)).await.expect("ok"),
                vec!["y".to_owned()]
            );
            let who = json!({ "at": 500, "actor": "ops", "tenant": "A", "store": store });
            let with = |fields: serde_json::Value| {
                let mut merged = who.clone();
                merged
                    .as_object_mut()
                    .expect("an object")
                    .extend(fields.as_object().expect("an object").clone());
                merged
            };
            let lines: Vec<serde_json::Value> =
                support::entries(&kept).iter().map(support::value).collect();
            assert_eq!(
                lines,
                vec![
                    with(json!({ "type": "store.deleted", "id": "x", "outcome": "ok" })),
                    with(json!({ "type": "store.deleted", "id": "x", "outcome": "missing" })),
                    with(json!({ "type": "store.pruned", "count": 1, "before": 200 })),
                ]
            );
        }

        // An unscoped call touches the unscoped partition: its entry names no tenant, even when
        // the wrapper's options name one.
        support::clear(&kept);
        let mut acme_options = options.clone();
        acme_options.tenant = Some("acme".to_owned());
        let acme = audited(Arc::clone(&backing.runs), acme_options);
        let unscoped = ScopeShape::default();
        assert_eq!(acme.delete("x", &unscoped).await.expect("ok"), Deleted::Missing);
        acme.prune(&PruneQueryShape::new(200), &unscoped).await.expect("ok");
        let tenants: Vec<Option<String>> =
            support::entries(&kept).into_iter().map(|entry| entry.tenant).collect();
        assert_eq!(tenants, vec![None, None]);
        support::clear(&kept);
        acme.delete("x", &a).await.expect("ok");
        let tenants: Vec<Option<String>> =
            support::entries(&kept).into_iter().map(|entry| entry.tenant).collect();
        assert_eq!(tenants, vec![Some("A".to_owned())]);

        let (mut refusing, _) = recording(fixed(500), |_| true);
        refusing.actor = Some("ops".to_owned());
        let failing = scoped(
            Arc::new(audited(Arc::clone(&backing.runs), refusing)) as Arc<dyn ManagedRunStoreShape>,
            a.clone(),
        );
        failing.create(ended("z", "z")).await.expect("created");
        let refused = ScopedLifecycle::delete(&failing, "z").await.expect_err("refused");
        let failure = support::audit_failure(&refused).expect("audit_failed");
        assert_eq!(
            (failure.code(), failure.0.to_string()),
            ("audit_failed", "sink down".to_owned())
        );
        assert_eq!(failure.serializable().name, "LugosError");
        assert!(backing.runs.load("z", &a).await.expect("ok").is_none());
    });
}

/// Values compared through their JSON form.
mod erased {
    pub trait Json {
        fn json(&self) -> serde_json::Value;
    }

    impl<T: serde::Serialize> Json for T {
        fn json(&self) -> serde_json::Value {
            serde_json::to_value(self).expect("JSON")
        }
    }
}

/// Managed memory stores with two interrupted runs of subject u1 in tenant A, one under a
/// durable desk and one under a non-durable desk, each with two requests: one approved, one
/// expired.
struct DeskWorld {
    stores: Stores,
    durable: lugos_hitl::ApprovalDesk,
    plain: lugos_hitl::ApprovalDesk,
    durable_run: String,
    durable_asked: Vec<lugos_core::AgentEvent>,
    plain_run: String,
}

fn desk_world() -> DeskWorld {
    let clock = MovableClock::new(1_000);
    let stores = memory_stores(clock.clone());
    let world = views(&stores, &subject("A", "u1"), clock.clone());
    let mut options = lugos_hitl::DeskOptions::new(Arc::clone(&world.approvals), clock.clone());
    options.runs = Some(lugos_hitl::DurableRuns {
        store: Arc::clone(&world.runs),
        ids: Arc::new(lugos_testing::sequential_ids("lease")),
        lease_ms: LEASE_MS,
    });
    let durable = lugos_hitl::create_approvals(options).expect("a desk");
    let plain = lugos_hitl::create_approvals(lugos_hitl::DeskOptions::new(
        Arc::clone(&world.approvals),
        clock.clone(),
    ))
    .expect("a desk");
    let interrupted = |prefix: &str, desk: &lugos_hitl::ApprovalDesk, durable_run: bool| {
        let tools = vec![write_tool("send"), write_tool("publish")];
        let agent = scripted(
            tools,
            vec![call_turn(&["send", "publish"], "{}")],
            clock.clone(),
            prefix,
            vec![],
        );
        let mut options = lugos_core::RunOptions::default();
        if durable_run {
            options.durable = Some(desk.durable_run().expect("durable"));
        }
        options.conversation = Some(lugos_core::Conversation::new(
            Arc::clone(&world.conversations),
            Some(format!("{prefix}c")),
        ));
        let asked_events =
            interrupts(&collect(agent.run("Send and publish.", options).expect("runs")));
        assert_eq!(asked_events.len(), 2);
        block_on(async {
            desk.record(&asked_events, &lugos_hitl::RecordOptions::new(["ana"], 1_000))
                .await
                .expect("recorded");
            let answered = desk
                .answer(
                    &asked(&asked_events[0]).0,
                    from_json(json!({ "actor": "ana", "answer": "approved" })),
                )
                .await
                .expect("answered");
            assert!(matches!(answered, lugos_hitl::AnswerOutcome::Ok { .. }));
        });
        (asked(&asked_events[0]).1.run_id, asked_events)
    };
    let (durable_run, durable_asked) = interrupted("d-", &durable, true);
    let (plain_run, _) = interrupted("p-", &plain, false);
    clock.set(5_000);
    DeskWorld { stores, durable, plain, durable_run, durable_asked, plain_run }
}

/// FR-GOV24: given a durable and a non-durable desk over managed memory stores, each with an
/// interrupted run whose requests are answered, one approved and one expired, when (a) the
/// documented sweep runs, (b) forget runs by the runs' labels, (c) the approval store alone is
/// pruned, then after (a) and (b) resumeOptions answers missing, never unrecorded, and the
/// durable desk's record rejects and writes nothing; after (c) the durable run is intact and
/// ready
#[test]
fn deletion_order() {
    let before = 10_000;
    let a = tenant_a();
    let (swept, forgotten, approvals_only) = (desk_world(), desk_world(), desk_world());
    block_on(async {
        let mut query = PruneQueryShape::new(before);
        query.status = Some(vec![lugos_core::RunStatus::Interrupted]);
        let pruned = swept.stores.runs.prune(&query, &a).await.expect("pruned");
        assert_eq!(pruned, vec![swept.durable_run.clone()]);
        for id in &pruned {
            swept.stores.approvals.delete(id, &a).await.expect("deleted");
        }
        let rest =
            swept.stores.approvals.prune(&PruneQueryShape::new(before), &a).await.expect("pruned");
        assert_eq!(rest, vec![swept.plain_run.clone()]);
        swept.stores.conversations.prune(&PruneQueryShape::new(before), &a).await.expect("pruned");

        let mut stores = ForgetStores::default();
        stores.runs = Some(Arc::new(scoped_lifecycle(&forgotten.stores.runs)));
        stores.approvals = Some(Arc::new(scoped_lifecycle(&forgotten.stores.approvals)));
        stores.conversations = Some(Arc::new(scoped_lifecycle(&forgotten.stores.conversations)));
        forget(&stores, &labels(&[("subject", "u1")]), &a).await.expect("forgot");

        for world in [&swept, &forgotten] {
            for (desk, run_id) in
                [(&world.durable, &world.durable_run), (&world.plain, &world.plain_run)]
            {
                let readiness = desk.resume_options(run_id, None).await.expect("read");
                assert!(matches!(readiness, lugos_hitl::ResumeReadiness::Missing));
            }
            let refused = world
                .durable
                .record(&world.durable_asked, &lugos_hitl::RecordOptions::new(["ana"], DAY))
                .await
                .expect_err("refused");
            assert!(is_config(&refused), "{refused}");
            let lifecycles: [&dyn LifecycleShape; 2] =
                [&*world.stores.lifecycles[0], &*world.stores.lifecycles[1]];
            for store in lifecycles {
                assert!(
                    store
                        .list(&ListQueryShape::new(1_000), &a)
                        .await
                        .expect("listed")
                        .items
                        .is_empty()
                );
            }
        }

        approvals_only
            .stores
            .approvals
            .prune(&PruneQueryShape::new(before), &a)
            .await
            .expect("pruned");
        let records =
            approvals_only.stores.approvals.for_run(&approvals_only.durable_run, &a).await;
        assert_eq!(records.expect("read").len(), 2);
        let record =
            approvals_only.stores.runs.load(&approvals_only.durable_run, &a).await.expect("read");
        assert_eq!(json!(record.expect("a record").status), json!("interrupted"));
        let readiness =
            approvals_only.durable.resume_options(&approvals_only.durable_run, None).await;
        assert!(matches!(readiness.expect("read"), lugos_hitl::ResumeReadiness::Ready { .. }));
    });
}

/// A managed store as the lifecycle `forget` takes.
fn scoped_lifecycle<T: LifecycleShape + ?Sized>(store: &Arc<T>) -> Recorded<T> {
    Recorded { kind: "", store: Arc::clone(store), order: Arc::default() }
}

/// What a partition holds of a unit: when it was last written, and the marks it reads.
#[derive(Clone)]
struct Held {
    at: u64,
    marks: Vec<String>,
}

const KINDS: [&str; 3] = ["run", "approval", "conversation"];

/// Writes `mark` into unit `id` of `kind` through the view of `tenant`, or the unscoped store.
async fn write(stores: &Stores, kind: &str, tenant: Option<&str>, id: &str, mark: &str) -> bool {
    let scope = tenant.map_or_else(ScopeShape::default, ScopeShape::tenant);
    match (kind, tenant) {
        ("run", Some(_)) => {
            let view = scoped(Arc::clone(&stores.runs), scope);
            view.create(ended(id, mark)).await.expect("ok") == lugos_core::Created::Ok
        }
        ("run", None) => {
            stores.runs.create(ended(id, mark), &scope).await.expect("ok")
                == lugos_core::Created::Ok
        }
        ("approval", Some(_)) => {
            let view = scoped(Arc::clone(&stores.approvals), scope);
            view.save_run(id, state(id, mark)).await.expect("ok");
            true
        }
        ("approval", None) => {
            stores.approvals.save_run(id, state(id, mark), &scope).await.expect("ok");
            true
        }
        (_, Some(_)) => {
            let view = scoped(Arc::clone(&stores.conversations), scope);
            ConversationStore::append(&view, id, exchange(mark, mark, mark)).await.expect("ok");
            true
        }
        (_, None) => {
            stores.conversations.append(id, exchange(mark, mark, mark), &scope).await.expect("ok");
            true
        }
    }
}

/// The marks unit `id` of `kind` reads through the view of `tenant`, or the unscoped store.
async fn read(stores: &Stores, kind: &str, tenant: Option<&str>, id: &str) -> Vec<String> {
    let scope = tenant.map_or_else(ScopeShape::default, ScopeShape::tenant);
    match (kind, tenant) {
        ("run", Some(_)) => {
            let found = scoped(Arc::clone(&stores.runs), scope).load(id).await.expect("ok");
            found.map(|record| record.state.agent).into_iter().collect()
        }
        ("run", None) => {
            let found = stores.runs.load(id, &scope).await.expect("ok");
            found.map(|record| record.state.agent).into_iter().collect()
        }
        ("approval", Some(_)) => {
            let found =
                scoped(Arc::clone(&stores.approvals), scope).load_run(id).await.expect("ok");
            found.map(|stored| stored.state.agent).into_iter().collect()
        }
        ("approval", None) => {
            let found = stores.approvals.load_run(id, &scope).await.expect("ok");
            found.map(|stored| stored.state.agent).into_iter().collect()
        }
        (_, Some(_)) => {
            let view = scoped(Arc::clone(&stores.conversations), scope);
            let found = ConversationStore::load(&view, id, 100).await.expect("ok");
            found.into_iter().map(|exchange| text_of(exchange.input)).collect()
        }
        (_, None) => {
            let found = stores.conversations.load(id, 100, &scope).await.expect("ok");
            found.into_iter().map(|exchange| text_of(exchange.input)).collect()
        }
    }
}

/// The lifecycle of `kind` through the view of `tenant`, or of the unscoped store.
fn lifecycle(stores: &Stores, kind: &str, tenant: Option<&str>) -> Box<dyn ScopedLifecycle> {
    let scope = tenant.map_or_else(ScopeShape::default, ScopeShape::tenant);
    match kind {
        "run" => Box::new(scoped(Arc::clone(&stores.runs), scope)),
        "approval" => Box::new(scoped(Arc::clone(&stores.approvals), scope)),
        _ => Box::new(scoped(Arc::clone(&stores.conversations), scope)),
    }
}

/// 200 seeded interleavings of writes, reads, lists, deletes and prunes over views of tenants A,
/// B and C and the unscoped store, for each kind; after each operation, every partition of the
/// kind reads exactly what its own model holds. A view of the empty scope stands for the
/// unscoped store's lifecycle, which it calls with that scope.
fn interleavings() {
    let mut random = seeded_random(1414);
    let tenants = [Some("A"), Some("B"), Some("C"), None];
    block_on(async {
        for round in 0..200 {
            let clock = MovableClock::new(0);
            let mut now = 0;
            let stores = memory_stores(clock.clone());
            let mut models: HashMap<(&str, Option<&str>), BTreeMap<String, Held>> = HashMap::new();
            for step in 0..15 {
                now += 1;
                clock.set(now);
                let kind = *random.pick(&KINDS).expect("a kind");
                let tenant = *random.pick(&tenants).expect("a tenant");
                let id = *random.pick(&["x", "y", "z"]).expect("an id");
                let operation = *random
                    .pick(&["write", "write", "read", "list", "delete", "prune"])
                    .expect("an operation");
                let where_ =
                    format!("round {round}, step {step}: {operation} {kind} {id} in {tenant:?}");
                let held = models.entry((kind, tenant)).or_default();
                match operation {
                    "write" => {
                        let mark = format!("{}:{round}:{step}", tenant.unwrap_or("-"));
                        let wrote = write(&stores, kind, tenant, id, &mark).await;
                        let previous = held.get(id).cloned();
                        if kind == "run" && previous.is_some() {
                            assert!(!wrote, "{where_}");
                        } else if kind == "conversation" {
                            let mut marks = previous.map(|held| held.marks).unwrap_or_default();
                            marks.push(mark);
                            held.insert(id.to_owned(), Held { at: now, marks });
                        } else {
                            held.insert(id.to_owned(), Held { at: now, marks: vec![mark] });
                        }
                    }
                    "read" => {
                        let expected =
                            held.get(id).map(|held| held.marks.clone()).unwrap_or_default();
                        assert_eq!(read(&stores, kind, tenant, id).await, expected, "{where_}");
                    }
                    "delete" => {
                        let expected =
                            if held.remove(id).is_some() { Deleted::Ok } else { Deleted::Missing };
                        let deleted =
                            lifecycle(&stores, kind, tenant).delete(id).await.expect("ok");
                        assert_eq!(deleted, expected, "{where_}");
                    }
                    "prune" => {
                        let before =
                            u64::try_from(random.int(0, i64::try_from(now).expect("small") + 1))
                                .expect("positive");
                        let expected: Vec<String> = held
                            .iter()
                            .filter(|(_, held)| held.at < before)
                            .map(|(key, _)| key.clone())
                            .collect();
                        for key in &expected {
                            held.remove(key);
                        }
                        let mut deleted = lifecycle(&stores, kind, tenant)
                            .prune(&PruneQueryShape::new(before))
                            .await
                            .expect("ok");
                        deleted.sort();
                        assert_eq!(deleted, expected, "{where_}");
                    }
                    _ => {}
                }
                for other in tenants {
                    let expected = models.entry((kind, other)).or_default().clone();
                    let page = lifecycle(&stores, kind, other)
                        .list(&ListQueryShape::new(1_000))
                        .await
                        .expect("ok");
                    let keys: Vec<String> = expected.keys().cloned().collect();
                    assert_eq!(ids(&page.items), keys, "{where_}; list of {other:?}");
                    for key in ["x", "y", "z"] {
                        let marks =
                            expected.get(key).map(|held| held.marks.clone()).unwrap_or_default();
                        assert_eq!(
                            read(&stores, kind, other, key).await,
                            marks,
                            "{where_}; read of {other:?}"
                        );
                    }
                }
            }
        }
    });
}

/// FR-GOV29: given the memory stores, the audited and encrypted wrappers and forget, when prune is
/// called with no before, NaN or Infinity, and forget with empty labels, then each rejects with
/// LugosConfigError and deletes nothing
#[test]
fn prune_and_forget_rejections() {
    // `before` is a required `u64`: no before, NaN and Infinity cannot be written (divergence
    // D-43). A `limit` of 0, the invalid prune query Rust can write, stands for them.
    let none = ScopeShape::default();
    let (options, kept) = keeping(fixed(0));
    let unused = EncryptOptions::new(Arc::new(Broken));
    let plain = memory_stores(fixed(0));
    let other = memory_stores(fixed(0));
    let value_runs = Arc::new(MemoryRunStore::<Value>::managed(fixed(0)));
    let value_approvals = Arc::new(MemoryApprovalStore::<Value, Value>::managed(fixed(0)));
    let stores: Vec<Arc<dyn LifecycleShape>> = vec![
        plain.lifecycles[0].clone(),
        plain.lifecycles[1].clone(),
        plain.lifecycles[2].clone(),
        Arc::new(audited(other.runs, options.clone())),
        Arc::new(audited(other.approvals, options.clone())),
        Arc::new(audited(other.conversations, options)),
        Arc::new(encrypted(value_runs as Arc<dyn ManagedRunStoreShape<Value>>, unused.clone())),
        Arc::new(encrypted(
            value_approvals as Arc<dyn ManagedApprovalStoreShape<Value, Value>>,
            unused.clone(),
        )),
        Arc::new(encrypted(
            support::conversations(fixed(0)) as Arc<dyn ManagedConversationStoreShape>,
            unused,
        )),
    ];
    block_on(plain.conversations.append("c", exchange("r", "i", "o"), &none)).expect("appended");
    let mut query = PruneQueryShape::new(1_000);
    query.limit = Some(0);
    for store in &stores {
        let refused = block_on(store.prune(&query, &none)).expect_err("rejected");
        assert!(is_config(&refused), "{refused}");
    }
    let mut forgotten = ForgetStores::default();
    forgotten.runs = Some(plain.lifecycles[0].clone());
    forgotten.approvals = Some(plain.lifecycles[1].clone());
    forgotten.conversations = Some(plain.lifecycles[2].clone());
    let refused = block_on(forget(&forgotten, &BTreeMap::new(), &none)).expect_err("rejected");
    assert!(is_config(&refused), "{refused}");
    assert!(support::entries(&kept).is_empty());
    assert_eq!(listed(&*plain.lifecycles[2], &none).len(), 1);
}

/// A stored exchange's input, which these tests write as text.
fn text_of(input: RunInput) -> String {
    match input {
        RunInput::Text(text) => text,
        RunInput::Parts(_) => panic!("a text input"),
    }
}
