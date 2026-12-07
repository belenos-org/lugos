// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/governance/test/acceptance/encrypted.test.ts
//!
//! FR-GOV17 to FR-GOV20 (ADR 0017, section 7): encrypting store wrappers pass the plain stores'
//! contracts, keep content sealed and clear fields clear, refuse every tampered or misplaced
//! ciphertext, and read the caller's keys at every operation. A key is 32 bytes, so the
//! reference's AES-GCM 128-bit and HMAC keys of FR-GOV20 cannot be written, and a key that only
//! decrypts is a ring that only opens (divergence D-41). The lifecycle contracts of
//! `lugos-testing` run through the bridge of `tests/support/bridge.rs`.

mod support;

use futures::executor::block_on;
use lugos_core::{
    ApprovalRecord, ApprovalStatus, ApprovalUpdate, BoxError, Clock, ConversationExchange, Lease,
    RunOptions, RunRecord,
};
use lugos_governance::{
    EncryptOptions, Encrypted, KeyRing, ManagedConversationStoreShape, encrypted, scoped,
};
use lugos_hitl::{
    ApprovalRecordOf, DeskOptions, DurableRuns, LifecycleShape, ManagedApprovalStoreShape,
    ManagedRunStoreShape, MemoryApprovalStore, MemoryRunStore, RunWriteOf, ScopeShape,
    create_approvals, managed_memory_approval_store, managed_memory_run_store,
};
use lugos_testing::{
    approval_store_contract, approval_store_lifecycle_contract, conversation_store_contract,
    conversation_store_lifecycle_contract, run_store_contract, run_store_lifecycle_contract,
    sequential_ids,
};
use serde::Serialize;
use serde_json::{Value, json};
use std::sync::Arc;
use support::bridge::Bridge;
use support::keys::{Broken, Ring, is_envelope, key, kid_of, refusal};
use support::recovered::recovered_run;
use support::{
    Conversations, LEASE_MS, MovableClock, RunWorld, call_turn, collect, conversations, error_code,
    fixed, from_json, scripted, write_tool,
};

const FAR: u64 = 1_000_000_000_000;

type Runs = Encrypted<dyn ManagedRunStoreShape<Value>>;
type Approvals = Encrypted<dyn ManagedApprovalStoreShape<Value, Value>>;
type Talks = Encrypted<dyn ManagedConversationStoreShape>;

fn options(keys: &Arc<impl KeyRing + 'static>) -> EncryptOptions {
    EncryptOptions::new(keys.clone())
}

fn sealed_runs(inner: Arc<MemoryRunStore<Value>>, keys: EncryptOptions) -> Runs {
    encrypted(inner as Arc<dyn ManagedRunStoreShape<Value>>, keys)
}

fn sealed_approvals(
    inner: Arc<MemoryApprovalStore<Value, Value>>,
    keys: EncryptOptions,
) -> Approvals {
    encrypted(inner as Arc<dyn ManagedApprovalStoreShape<Value, Value>>, keys)
}

fn sealed_talks(inner: Arc<Conversations>, keys: EncryptOptions) -> Talks {
    encrypted(inner as Arc<dyn ManagedConversationStoreShape>, keys)
}

fn value_runs(clock: Arc<dyn Clock>) -> Arc<MemoryRunStore<Value>> {
    Arc::new(MemoryRunStore::<Value>::managed(clock))
}

fn value_approvals(clock: Arc<dyn Clock>) -> Arc<MemoryApprovalStore<Value, Value>> {
    Arc::new(MemoryApprovalStore::<Value, Value>::managed(clock))
}

fn state(run_id: &str, text: &str) -> Value {
    json!({
        "version": 1, "runId": run_id, "agent": "assistant",
        "messages": [{ "role": "user", "content": [{ "type": "text", "text": text }] }],
        "step": 1, "usage": { "inputTokens": 1, "outputTokens": 0 },
        "pendingToolCalls": [], "toolResults": [], "approvals": [],
    })
}

fn run(run_id: &str, text: &str) -> RunRecord {
    run_of(run_id, state(run_id, text))
}

/// A running record of `run_id` holding `state`, leased by `o`.
fn run_of(run_id: &str, state: Value) -> RunRecord {
    from_json(json!({
        "runId": run_id, "state": state, "status": "running", "version": 0,
        "lease": { "owner": "o", "expiresAt": FAR }, "journal": [],
    }))
}

/// Core stores over the encrypted wrappers of fresh memory stores on `clock`, unscoped.
fn sealed_world(clock: Arc<MovableClock>, keys: &Arc<Ring>) -> RunWorld {
    let none = ScopeShape::default();
    let runs = sealed_runs(value_runs(clock.clone()), options(keys));
    let approvals = sealed_approvals(value_approvals(clock.clone()), options(keys));
    let talks = sealed_talks(conversations(clock.clone()), options(keys));
    RunWorld {
        runs: Arc::new(scoped(Arc::new(runs) as Arc<dyn ManagedRunStoreShape>, none.clone())),
        approvals: Arc::new(scoped(
            Arc::new(approvals) as Arc<dyn ManagedApprovalStoreShape>,
            none.clone(),
        )),
        conversations: Arc::new(scoped(
            Arc::new(talks) as Arc<dyn ManagedConversationStoreShape>,
            none,
        )),
        clock,
    }
}

fn run_cases(cases: Vec<lugos_testing::ContractCase>, failed: &mut Vec<String>) {
    for case in cases {
        if let Err(error) = block_on(case.run()) {
            failed.push(format!("{}: {error}", case.name));
        }
    }
}

/// FR-GOV17: given encrypted wrappers over the memory stores with JsonValue slots and an
/// AES-256-GCM key ring, when the store and lifecycle contracts run and a durable agent with an
/// approval and a conversation is killed after its reply save point, recovered, interrupted and
/// resumed through a desk on them, then every case passes and the run ends end with the output it
/// has over plain stores
#[test]
fn contracts_and_a_recovered_run() {
    let keys = Ring::one();
    let none = ScopeShape::default();
    let mut failed = Vec::new();
    let (k1, k2, k3, k4, k5, k6) =
        (keys.clone(), keys.clone(), keys.clone(), keys.clone(), keys.clone(), keys.clone());
    let (n1, n2, n3) = (none.clone(), none.clone(), none.clone());
    run_cases(
        run_store_contract(move || {
            let store = sealed_runs(value_runs(fixed(0)), options(&k1));
            scoped(Arc::new(store) as Arc<dyn ManagedRunStoreShape>, n1.clone())
        }),
        &mut failed,
    );
    run_cases(
        approval_store_contract(move || {
            let store = sealed_approvals(value_approvals(fixed(0)), options(&k2));
            scoped(Arc::new(store) as Arc<dyn ManagedApprovalStoreShape>, n2.clone())
        }),
        &mut failed,
    );
    run_cases(
        conversation_store_contract(move || {
            let store = sealed_talks(conversations(fixed(0)), options(&k3));
            scoped(Arc::new(store) as Arc<dyn ManagedConversationStoreShape>, n3.clone())
        }),
        &mut failed,
    );
    run_cases(
        run_store_lifecycle_contract(move |at| Bridge(sealed_runs(value_runs(at), options(&k4)))),
        &mut failed,
    );
    run_cases(
        approval_store_lifecycle_contract(move |at| {
            Bridge(sealed_approvals(value_approvals(at), options(&k5)))
        }),
        &mut failed,
    );
    run_cases(
        conversation_store_lifecycle_contract(move |at| {
            Bridge(sealed_talks(conversations(at), options(&k6)))
        }),
        &mut failed,
    );
    assert_eq!(failed, Vec::<String>::new());

    let sealed_clock = MovableClock::new(1_000);
    let sealed =
        recovered_run(&sealed_world(sealed_clock.clone(), &keys), &sealed_clock, "Send hello.");
    let plain_clock = MovableClock::new(1_000);
    let plain_world = RunWorld {
        runs: Arc::new(managed_memory_run_store(plain_clock.clone())),
        approvals: Arc::new(managed_memory_approval_store(plain_clock.clone())),
        conversations: conversations(plain_clock.clone()),
        clock: plain_clock.clone(),
    };
    let plain = recovered_run(&plain_world, &plain_clock, "Send hello.");
    assert_eq!(json!(sealed.stop_reason), json!("end"));
    assert_eq!(sealed.output, plain.output);
}

/// The value at `pointer` of `view`, replaced by `SEALED` and kept in `slots`, if present.
fn mask(view: &mut Value, pointer: &str, slots: &mut Vec<Value>) {
    if let Some(slot) = view.pointer_mut(pointer) {
        slots.push(std::mem::replace(slot, json!("SEALED")));
    }
}

fn mask_run(view: &mut Value, slots: &mut Vec<Value>) {
    mask(view, "/state", slots);
    let entries = view["journal"].as_array().map_or(0, Vec::len);
    for index in 0..entries {
        let outcome = format!("/journal/{index}/outcome");
        let slot = match view.pointer(&format!("{outcome}/type")).and_then(Value::as_str) {
            Some("returned") => "value",
            Some("coded") => "message",
            Some("threw") => "error/message",
            _ => continue,
        };
        mask(view, &format!("{outcome}/{slot}"), slots);
    }
    let end =
        if view.pointer("/end/error").is_some() { "/end/error/message" } else { "/end/output" };
    mask(view, end, slots);
}

fn mask_record(view: &mut Value, slots: &mut Vec<Value>) {
    for field in ["input", "editedInput", "content", "reason", "requestReason", "elicitation"] {
        mask(view, &format!("/{field}"), slots);
    }
}

fn mask_exchange(view: &mut Value, slots: &mut Vec<Value>) {
    mask(view, "/input", slots);
    mask(view, "/output", slots);
}

fn to_json<T: Serialize>(value: &T) -> Value {
    serde_json::to_value(value).expect("JSON")
}

/// FR-GOV18: given canaries in every content field of runs, journals, ends, approvals and
/// conversations written through the encrypted stores, when the inner stores are serialized,
/// then no canary appears, every clear field equals its value in plain stores holding the same
/// data, and each sealed slot holds an envelope with a 12-byte IV
#[test]
fn canaries() {
    let keys = Ring::one();
    let clock = fixed(500);
    let none = ScopeShape::default();
    let inner =
        (value_runs(clock.clone()), value_approvals(clock.clone()), conversations(clock.clone()));
    let sealed = (
        Arc::new(sealed_runs(inner.0.clone(), options(&keys))) as Arc<dyn ManagedRunStoreShape>,
        Arc::new(sealed_approvals(inner.1.clone(), options(&keys)))
            as Arc<dyn ManagedApprovalStoreShape>,
        Arc::new(sealed_talks(inner.2.clone(), options(&keys)))
            as Arc<dyn ManagedConversationStoreShape>,
    );
    let plain = (
        Arc::new(managed_memory_run_store(clock.clone())) as Arc<dyn ManagedRunStoreShape>,
        Arc::new(managed_memory_approval_store(clock.clone()))
            as Arc<dyn ManagedApprovalStoreShape>,
        conversations(clock.clone()) as Arc<dyn ManagedConversationStoreShape>,
    );
    let journal = json!([
        { "key": "r1:1:0", "outcome": { "type": "returned", "value": { "said": "CANARY-VALUE" }, "usage": { "inputTokens": 3 } } },
        { "key": "r1:1:1", "outcome": { "type": "coded", "code": "tool_failed", "message": "CANARY-CODED" } },
        { "key": "r1:1:2", "attempt": "q0", "outcome": { "type": "threw", "error": { "name": "TypeError", "message": "CANARY-THREW", "code": "x" } } },
        { "key": "r1:1:3" },
    ]);
    let runs: Vec<RunRecord> = from_json(json!([
        { "runId": "r1", "state": state("r1", "CANARY-STATE"), "status": "ended",
          "end": { "stopReason": "end", "output": "CANARY-OUTPUT" }, "version": 2, "journal": journal },
        { "runId": "r2", "state": state("r2", "CANARY-STATE"), "status": "ended",
          "end": { "error": { "name": "LugosError", "message": "CANARY-ERROR", "code": "model_failed" } },
          "version": 0, "journal": [] },
    ]));
    let records: Vec<ApprovalRecord> = from_json(json!([
        { "requestId": "q1", "runId": "r1", "callId": "c1", "toolName": "send",
          "input": { "to": "CANARY-INPUT" }, "effect": "write", "assignees": ["ana"], "createdAt": 100,
          "expiresAt": FAR, "status": "pending", "requestReason": "CANARY-REQUEST", "version": 0 },
        { "requestId": "q2", "runId": "r1", "assignees": ["ana"], "createdAt": 100, "expiresAt": FAR,
          "status": "pending", "elicitation": { "message": "CANARY-ASK", "requestedSchema": { "type": "object" } },
          "outcomeUnknown": { "key": "r1:1:0" }, "version": 0 },
    ]));
    for store in [&sealed, &plain] {
        block_on(async {
            for record in &runs {
                store.0.create(record.clone(), &none).await.expect("created");
            }
            let stored = from_json(state("r1", "CANARY-STORED"));
            store.1.save_run("r1", stored, &none).await.expect("saved");
            for record in &records {
                store.1.put(record.clone(), &none).await.expect("put");
            }
            let mut edited = ApprovalUpdate::new(ApprovalStatus::Edited);
            edited.answered_by = Some("ana".to_owned());
            edited.answered_at = Some(200);
            edited.edited_input = Some(json!({ "to": "CANARY-EDITED" }));
            edited.reason = Some("CANARY-REASON".to_owned());
            store.1.answer("q1", 0, edited, &none).await.expect("answered");
            let mut approved = ApprovalUpdate::new(ApprovalStatus::Approved);
            approved.answered_by = Some("ana".to_owned());
            approved.answered_at = Some(200);
            approved.content = Some(json!({ "pick": "CANARY-CONTENT" }));
            approved.action = Some(from_json(json!("accept")));
            store.1.answer("q2", 0, approved, &none).await.expect("answered");
            let exchange = ConversationExchange {
                run_id: "r1".to_owned(),
                input: "CANARY-IN".to_owned(),
                output: json!({ "text": "CANARY-OUT" }),
            };
            store.2.append("c1", exchange, &none).await.expect("appended");
        });
    }

    let stored = block_on(async {
        let mut runs = Vec::new();
        for id in ["r1", "r2"] {
            runs.push(to_json(
                &ManagedRunStoreShape::<Value>::load(&*inner.0, id, &none).await.expect("loaded"),
            ));
        }
        let run = ManagedApprovalStoreShape::<Value, Value>::load_run(&*inner.1, "r1", &none)
            .await
            .expect("loaded")
            .expect("a stored run");
        let records = ManagedApprovalStoreShape::<Value, Value>::for_run(&*inner.1, "r1", &none)
            .await
            .expect("read");
        let exchanges =
            ManagedConversationStoreShape::load(&*inner.2, "c1", 5, &none).await.expect("read");
        json!({
            "runs": runs,
            "run": { "state": run.state, "version": run.version, "claimed": run.claimed },
            "records": to_json(&records),
            "exchanges": to_json(&exchanges),
        })
    });
    assert!(!stored.to_string().contains("CANARY"), "{stored}");
    let (sealed_r1, plain_r1) =
        block_on(async { (sealed.0.load("r1", &none).await, plain.0.load("r1", &none).await) });
    assert_eq!(sealed_r1.expect("loaded"), plain_r1.expect("loaded"));

    let plain_view = block_on(async {
        let r1 = plain.0.load("r1", &none).await.expect("loaded");
        let r2 = plain.0.load("r2", &none).await.expect("loaded");
        let run = plain.1.load_run("r1", &none).await.expect("loaded").expect("a stored run");
        let records = plain.1.for_run("r1", &none).await.expect("read");
        let exchanges = plain.2.load("c1", 5, &none).await.expect("read");
        json!({
            "runs": [to_json(&r1), to_json(&r2)],
            "run": { "state": to_json(&run.state), "version": run.version, "claimed": run.claimed },
            "records": to_json(&records),
            "exchanges": to_json(&exchanges),
        })
    });
    // Each view of the inner stores, masked, equals the plain one masked; its masked slots are
    // all envelopes: 7 in the runs, 1 stored run, 6 in the requests, 2 in the exchange.
    type Masker = fn(&mut Value, &mut Vec<Value>);
    let views: [(&str, Masker, usize); 4] = [
        ("/runs", mask_run, 7),
        ("/run", |view, slots| mask(view, "/state", slots), 1),
        ("/records", mask_record, 6),
        ("/exchanges", mask_exchange, 2),
    ];
    for (pointer, masker, count) in views {
        let (mut sealed_view, mut plain_view) = (
            stored.pointer(pointer).cloned().expect("a view"),
            plain_view.pointer(pointer).cloned().expect("a view"),
        );
        let (mut sealed_slots, mut plain_slots) = (Vec::new(), Vec::new());
        for (view, slots) in
            [(&mut sealed_view, &mut sealed_slots), (&mut plain_view, &mut plain_slots)]
        {
            match view {
                Value::Array(items) => items.iter_mut().for_each(|item| masker(item, slots)),
                view => masker(view, slots),
            }
        }
        assert_eq!(sealed_view, plain_view, "{pointer}");
        assert_eq!(sealed_slots.len(), count, "{pointer}");
        assert!(sealed_slots.iter().all(is_envelope), "{pointer}: {sealed_slots:?}");
    }
}

type Sealed = dyn Fn(&str, &ScopeShape) -> Value;
type Put = dyn Fn(&str, Value, &ScopeShape);
type Read = dyn Fn(&str, &ScopeShape) -> Result<(), BoxError>;

/// How the test reaches one store kind's sealed value of a record.
struct Kind {
    name: &'static str,
    sealed: Box<Sealed>,
    put: Box<Put>,
    read: Box<Read>,
}

/// The envelope `envelope` with `change` applied to its string fields.
fn flip(envelope: &Value, change: impl Fn(&mut serde_json::Map<String, Value>)) -> Value {
    let mut envelope = envelope.clone();
    if let Some(fields) = envelope.as_object_mut() {
        change(fields);
    }
    envelope
}

/// FR-GOV19: given two sealed records of each kind, when a ciphertext byte changes, a sealed value
/// moves to another record, tenant, field or store kind, a key id names no key, a clear value
/// stands where a sealed one is expected, and a durable run’s key ring rejects at a save point,
/// then each read rejects store_decrypt_failed, or store_key_unavailable for the unknown key, and
/// the run ends run_store_failed
#[test]
fn tampered_and_misplaced() {
    // k1b names the same key as k1: only the associated data tells a relabelled value apart.
    let keys = Ring::new(&[("k1", key(1)), ("k1b", key(1))], "k1");
    let clock = fixed(0);
    let (a, b) = (ScopeShape::tenant("A"), ScopeShape::tenant("B"));
    let inner = (value_runs(clock.clone()), value_approvals(clock.clone()), conversations(clock));
    let runs = Arc::new(sealed_runs(inner.0.clone(), options(&keys)));
    let approvals = Arc::new(sealed_approvals(inner.1.clone(), options(&keys)));
    let talks = Arc::new(sealed_talks(inner.2.clone(), options(&keys)));
    block_on(async {
        for scope in [&a, &b] {
            for id in ["x", "y"] {
                ManagedRunStoreShape::<lugos_core::SerializedRunState>::create(
                    &*runs,
                    run(id, "secret"),
                    scope,
                )
                .await
                .expect("created");
                let stored: lugos_core::SerializedRunState = from_json(state(id, "secret"));
                ManagedApprovalStoreShape::<lugos_core::SerializedRunState>::save_run(
                    &*approvals,
                    id,
                    stored,
                    scope,
                )
                .await
                .expect("saved");
                let exchange = from_json(
                    json!({ "runId": format!("{id}-1"), "input": "secret", "output": "secret" }),
                );
                talks.append(id, exchange, scope).await.expect("appended");
            }
        }
    });
    let kinds = {
        let (i0, i0b, i1, i1b, i2, i2b) = (
            inner.0.clone(),
            inner.0.clone(),
            inner.1.clone(),
            inner.1.clone(),
            inner.2.clone(),
            inner.2.clone(),
        );
        let (r, ap, t) = (runs.clone(), approvals.clone(), talks.clone());
        [
            Kind {
                name: "run",
                sealed: Box::new(move |id, scope| {
                    let record = block_on(ManagedRunStoreShape::<Value>::load(&*i0, id, scope));
                    record.expect("loaded").map_or(Value::Null, |record| record.state)
                }),
                put: Box::new(move |id, value, scope| {
                    let mut write = RunWriteOf::<Value>::default();
                    write.state = Some(value);
                    write.expires_at = Some(FAR);
                    let lease = Lease { owner: "o".to_owned(), version: 0, expires_at: FAR };
                    block_on(i0b.write(id, lease, write, scope)).expect("written");
                }),
                read: Box::new(move |id, scope| {
                    block_on(ManagedRunStoreShape::<lugos_core::SerializedRunState>::load(
                        &*r, id, scope,
                    ))
                    .map(|_| ())
                }),
            },
            Kind {
                name: "approval",
                sealed: Box::new(move |id, scope| {
                    let run = block_on(ManagedApprovalStoreShape::<Value, Value>::load_run(
                        &*i1, id, scope,
                    ));
                    run.expect("loaded").map_or(Value::Null, |run| run.state)
                }),
                put: Box::new(move |id, value, scope| {
                    block_on(ManagedApprovalStoreShape::<Value, Value>::save_run(
                        &*i1b, id, value, scope,
                    ))
                    .expect("saved");
                }),
                read: Box::new(move |id, scope| {
                    block_on(ManagedApprovalStoreShape::<lugos_core::SerializedRunState>::load_run(
                        &*ap, id, scope,
                    ))
                    .map(|_| ())
                }),
            },
            Kind {
                name: "conversation",
                sealed: Box::new(move |id, scope| {
                    let exchanges =
                        block_on(ManagedConversationStoreShape::load(&*i2, id, 1, scope))
                            .expect("loaded");
                    exchanges.first().map_or(Value::Null, |exchange| exchange.output.clone())
                }),
                put: Box::new(move |id, value, scope| {
                    block_on(async {
                        let held = ManagedConversationStoreShape::load(&*i2b, id, 1, scope)
                            .await
                            .expect("loaded");
                        let mut exchange = held.first().cloned().expect("an exchange");
                        i2b.delete(id, scope).await.expect("deleted");
                        exchange.output = value;
                        ManagedConversationStoreShape::append(&*i2b, id, exchange, scope)
                            .await
                            .expect("appended");
                    });
                }),
                read: Box::new(move |id, scope| block_on(t.load(id, 1, scope)).map(|_| ())),
            },
        ]
    };
    for kind in &kinds {
        let original = (kind.sealed)("x", &a);
        let mut outcomes = Vec::new();
        // (a) One byte of the ciphertext changes.
        let changed = flip(&original, |fields| {
            let ct = fields["ct"].as_str().unwrap_or("").to_owned();
            let first = if ct.starts_with('A') { "B" } else { "A" };
            fields.insert("ct".to_owned(), json!(format!("{first}{}", &ct[1..])));
        });
        (kind.put)("x", changed, &a);
        outcomes.push(("a", refusal((kind.read)("x", &a))));
        // (b) The sealed value of x moves to y; (c) to the same id in tenant B.
        (kind.put)("y", original.clone(), &a);
        outcomes.push(("b", refusal((kind.read)("y", &a))));
        (kind.put)("x", original.clone(), &b);
        outcomes.push(("c", refusal((kind.read)("x", &b))));
        // (e) The key id names no key; (f) a clear value stands where a sealed one is expected.
        (kind.put)(
            "x",
            flip(&original, |fields| {
                fields.insert("kid".to_owned(), json!("retired"));
            }),
            &a,
        );
        outcomes.push(("e", refusal((kind.read)("x", &a))));
        // A sealed value relabelled with another key id fails to open, even under the same key.
        (kind.put)(
            "x",
            flip(&original, |fields| {
                fields.insert("kid".to_owned(), json!("k1b"));
            }),
            &a,
        );
        outcomes.push(("kid", refusal((kind.read)("x", &a))));
        (kind.put)("x", json!({ "v": 1, "text": "clear" }), &a);
        outcomes.push(("f", refusal((kind.read)("x", &a))));
        let failed = "store_decrypt_failed".to_owned();
        assert_eq!(
            (kind.name, outcomes),
            (
                kind.name,
                vec![
                    ("a", failed.clone()),
                    ("b", failed.clone()),
                    ("c", failed.clone()),
                    ("e", "store_key_unavailable".to_owned()),
                    ("kid", failed.clone()),
                    ("f", failed),
                ]
            )
        );
    }
    // (d) A run's sealed state moved to the same run's stored run in the approval store (another
    // store kind), and a request's sealed input moved to its content (another field).
    let moved = (kinds[0].sealed)("y", &b);
    (kinds[1].put)("y", moved, &b);
    assert_eq!(refusal((kinds[1].read)("y", &b)), "store_decrypt_failed");
    let none = ScopeShape::default();
    block_on(async {
        let request: ApprovalRecord = from_json(json!({
            "requestId": "q", "runId": "y", "input": { "to": "secret" }, "assignees": [],
            "createdAt": 0, "expiresAt": FAR, "status": "pending", "version": 0,
        }));
        ManagedApprovalStoreShape::<lugos_core::SerializedRunState>::put(
            &*approvals,
            request,
            &none,
        )
        .await
        .expect("put");
        let found: Option<ApprovalRecordOf<Value>> =
            ManagedApprovalStoreShape::<Value, Value>::get(&*inner.1, "q", &none)
                .await
                .expect("read");
        let mut update = ApprovalUpdate::new(ApprovalStatus::Approved);
        update.content = found.and_then(|found| found.record.input);
        ManagedApprovalStoreShape::<Value, Value>::answer(&*inner.1, "q", 0, update, &none)
            .await
            .expect("answered");
    });
    let read = block_on(ManagedApprovalStoreShape::<lugos_core::SerializedRunState>::get(
        &*approvals,
        "q",
        &none,
    ));
    assert_eq!(refusal(read), "store_decrypt_failed");

    // (g) A key ring that rejects in `current` at a durable run's save point.
    let broken = Arc::new(Broken);
    let at = MovableClock::new(1_000);
    let store = sealed_approvals(value_approvals(at.clone()), options(&broken));
    let mut desk = DeskOptions::new(
        Arc::new(scoped(Arc::new(store) as Arc<dyn ManagedApprovalStoreShape>, none.clone())),
        at.clone(),
    );
    let runs = sealed_runs(value_runs(at.clone()), options(&broken));
    desk.runs = Some(DurableRuns {
        store: Arc::new(scoped(Arc::new(runs) as Arc<dyn ManagedRunStoreShape>, none)),
        ids: Arc::new(sequential_ids("l-")),
        lease_ms: LEASE_MS,
    });
    let desk = create_approvals(desk).expect("a desk");
    let mut options = RunOptions::default();
    options.durable = Some(desk.durable_run().expect("durable"));
    let agent =
        scripted(vec![write_tool("send")], vec![call_turn(&["send"], "{}")], at, "g-", vec![]);
    let events = collect(agent.run("Send.", options).expect("runs"));
    assert_eq!(error_code(&events).as_deref(), Some("run_store_failed"));
}

/// FR-GOV20: given a key ring moving from k1 to k2 that records its calls and scopes, AES-GCM
/// 128-bit and HMAC current keys, and a decrypt-only key, when records are written under k1, read
/// and rewritten under k2, a value is sealed twice and each wrong key is used, then old records
/// open by id, rewritten fields carry k2, the ring is read at every operation with the call’s
/// scope, two seals differ, each wrong key rejects LugosConfigError and the decrypt-only key opens
#[test]
fn rotation() {
    let keys = Ring::new(&[("k1", key(1)), ("k2", key(2))], "k1");
    let clock = fixed(0);
    let a = ScopeShape::tenant("A");
    let inner = (value_runs(clock.clone()), value_approvals(clock));
    let runs =
        Arc::new(sealed_runs(inner.0.clone(), options(&keys))) as Arc<dyn ManagedRunStoreShape>;
    let approvals = Arc::new(sealed_approvals(inner.1.clone(), options(&keys)))
        as Arc<dyn ManagedApprovalStoreShape>;
    let request: ApprovalRecord = from_json(json!({
        "requestId": "q1", "runId": "r1", "input": { "to": "x" }, "assignees": [], "createdAt": 0,
        "expiresAt": FAR, "status": "pending", "version": 0,
    }));
    // The sealed state of a run, as the inner store holds it.
    let raw = |id: &str| {
        let record = block_on(ManagedRunStoreShape::<Value>::load(&*inner.0, id, &a));
        record.expect("loaded").expect("a record").state
    };
    block_on(async {
        runs.create(run("r1", "same"), &a).await.expect("created");
        runs.create(run_of("r2", state("r1", "same")), &a).await.expect("created");
        approvals.put(request, &a).await.expect("put");
    });
    assert_eq!(keys.current_scopes(), vec![a.clone(); 3]);
    // The same state sealed twice gives two envelopes.
    assert_ne!(raw("r1"), raw("r2"));

    keys.use_key("k2");
    let before = keys.by_id_scopes().len();
    let loaded = block_on(runs.load("r1", &a)).expect("loaded").expect("a record");
    assert_eq!(to_json(&loaded.state), state("r1", "same"));
    let found = block_on(approvals.get("q1", &a)).expect("read").expect("a record");
    assert_eq!(found.input, Some(json!({ "to": "x" })));
    assert_eq!(keys.by_id_scopes()[before..], [a.clone(), a.clone()]);
    assert!(block_on(runs.load("r1", &a)).expect("loaded").is_some());
    assert_eq!(keys.by_id_scopes().len(), before + 3);

    block_on(async {
        let mut write = lugos_core::RunWrite::default();
        write.state = Some(from_json(state("r1", "next")));
        write.expires_at = Some(FAR);
        let lease = Lease { owner: "o".to_owned(), version: 0, expires_at: FAR };
        runs.write("r1", lease, write, &a).await.expect("written");
        let mut edited = ApprovalUpdate::new(ApprovalStatus::Edited);
        edited.edited_input = Some(json!({ "to": "y" }));
        edited.reason = Some("why".to_owned());
        edited.answered_by = Some("ana".to_owned());
        approvals.answer("q1", 0, edited, &a).await.expect("answered");
    });
    assert_eq!(kid_of(&raw("r1")).as_deref(), Some("k2"));
    let answered = block_on(ManagedApprovalStoreShape::<Value, Value>::get(&*inner.1, "q1", &a))
        .expect("read")
        .expect("a record")
        .record;
    let kids = [answered.edited_input, answered.reason.map(Value::String), answered.input]
        .map(|slot| slot.as_ref().and_then(kid_of));
    assert_eq!(kids, [Some("k2".to_owned()), Some("k2".to_owned()), Some("k1".to_owned())]);

    // An AES-GCM 128-bit or HMAC key cannot be written: a key is 32 bytes (divergence D-41). A
    // key that only decrypts is a ring that seals nothing and opens by id.
    let retired = Arc::new(Ring::default());
    retired.set("k1", key(1));
    let opened = block_on(ManagedRunStoreShape::<lugos_core::SerializedRunState>::load(
        &sealed_runs(inner.0.clone(), options(&retired)),
        "r2",
        &a,
    ))
    .expect("opened")
    .expect("a record");
    assert_eq!(to_json(&opened.state), state("r1", "same"));
    let fresh = sealed_runs(value_runs(fixed(0)), options(&retired));
    let refused = block_on(ManagedRunStoreShape::<lugos_core::SerializedRunState>::create(
        &fresh,
        run("b", "x"),
        &ScopeShape::default(),
    ));
    assert!(refused.is_err());
    let missing =
        block_on(ManagedRunStoreShape::<Value>::load(&fresh, "b", &ScopeShape::default()));
    assert!(missing.expect("read").is_none());
}
