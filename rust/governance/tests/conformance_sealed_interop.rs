// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! The Rust writer of the sealed-store interop (ADR 0021, section 3; FR-PRT15). Rust seals the
//! approval store of `conformance/interop/sealed-store.json` under its test key with `encrypted`
//! and writes what the inner store then holds to `conformance/out/rust/sealed/store.json`. It
//! opens the stores the reference and Python sealed, when they are there, and writes the records
//! it opens to `opened-<party>.json` beside its own, where `scripts/interop-sealed.ts check`
//! compares them with the input. The `interop` stage runs each test on its own: every party
//! seals, then each opens the others'. The sealing test also seals the clear records of the media
//! fixture `conformance/fixtures/media/sealed.json` (M21, ADR 0026 §5; FR-PMD12) under its key
//! into `media.json`, which the reference opens in `check`; the stage runs that test alone, by its
//! exact name, so the media store is sealed there rather than in a test of its own.

mod support;

use futures::FutureExt;
use futures::executor::block_on;
use futures::future::{self, BoxFuture};
use lugos_core::{
    ApprovalRecord, BoxError, Clock, ConversationExchange, Elicitation, RunRecord,
    SerializedRunState,
};
use lugos_governance::{
    CurrentKey, EncryptOptions, Encrypted, KeyRing, ManagedConversationStoreShape, encrypted,
};
use lugos_hitl::{
    ApprovalRecordOf, ManagedApprovalStoreShape, ManagedRunStoreShape, MemoryApprovalStore,
    MemoryRunStore, ScopeShape,
};
use lugos_testing::{canonical, fixed_clock};
use serde_json::{Value, json};
use std::path::{Path, PathBuf};
use std::sync::Arc;

type Inner = Arc<MemoryApprovalStore<Value, Value>>;
type Sealed = Encrypted<dyn ManagedApprovalStoreShape<Value, Value>>;

/// The parties whose stores Rust opens.
const OTHERS: [&str; 2] = ["reference", "python"];

/// The input's one test key, which seals and opens.
struct InputRing {
    kid: String,
    key: [u8; 32],
}

impl KeyRing for InputRing {
    fn current<'a>(&'a self, _: &'a ScopeShape) -> BoxFuture<'a, Result<CurrentKey, BoxError>> {
        future::ready(Ok(CurrentKey::new(&self.kid, self.key))).boxed()
    }

    fn by_id<'a>(
        &'a self,
        id: &'a str,
        _: &'a ScopeShape,
    ) -> BoxFuture<'a, Result<Option<[u8; 32]>, BoxError>> {
        future::ready(Ok((id == self.kid).then_some(self.key))).boxed()
    }
}

/// `conformance/` of the repository.
fn conformance() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../conformance")
}

fn read_json(path: &Path) -> Value {
    let text = std::fs::read_to_string(path).expect("the file can be read");
    serde_json::from_str(&text).expect("the file is JSON")
}

/// The input: its key and its records.
fn input() -> Value {
    read_json(&conformance().join("interop/sealed-store.json"))
}

/// The input's records, without its key.
fn clear(input: &Value) -> Value {
    json!({ "runs": input["runs"], "approvals": input["approvals"] })
}

/// The scope of a run or record entry.
fn scope_of(entry: &Value) -> ScopeShape {
    entry["tenant"].as_str().map_or_else(ScopeShape::default, ScopeShape::tenant)
}

/// `value` with the tenant of `entry`, if it has one.
fn with_tenant(entry: &Value, mut value: Value) -> Value {
    if let Some(tenant) = entry.get("tenant") {
        value["tenant"] = tenant.clone();
    }
    value
}

fn to_json(value: &impl serde::Serialize) -> Value {
    serde_json::to_value(value).expect("a JSON form")
}

/// The key ring of a file's `key`: its id and its hex AES-256 key.
fn ring(input: &Value) -> Arc<InputRing> {
    let hex = input["key"]["key"].as_str().expect("a hex key");
    let mut key = [0u8; 32];
    for (at, byte) in key.iter_mut().enumerate() {
        *byte = u8::from_str_radix(&hex[2 * at..2 * at + 2], 16).expect("hex");
    }
    let kid = input["key"]["kid"].as_str().expect("a key id").to_owned();
    Arc::new(InputRing { kid, key })
}

/// An inner memory store with JSON slots and `encrypted` over it, with the input's key.
fn stores(input: &Value) -> (Inner, Sealed) {
    let clock: Arc<dyn Clock> = Arc::new(fixed_clock(0, 0));
    let inner = Arc::new(MemoryApprovalStore::<Value, Value>::managed(clock));
    let options = EncryptOptions::new(ring(input));
    let sealed =
        encrypted(inner.clone() as Arc<dyn ManagedApprovalStoreShape<Value, Value>>, options);
    (inner, sealed)
}

/// The input's runs and records read through `store`, in the input's shape.
async fn opened(input: &Value, store: &Sealed) -> Value {
    let mut runs = Vec::new();
    for entry in input["runs"].as_array().expect("runs") {
        let run_id = entry["runId"].as_str().expect("a run id");
        let loaded = ManagedApprovalStoreShape::<SerializedRunState, Elicitation>::load_run(
            store,
            run_id,
            &scope_of(entry),
        )
        .await
        .expect("the run opens")
        .expect("a stored run");
        runs.push(with_tenant(entry, json!({ "runId": run_id, "state": to_json(&loaded.state) })));
    }
    let mut approvals = Vec::new();
    for entry in input["approvals"].as_array().expect("approvals") {
        let request_id = entry["record"]["requestId"].as_str().expect("a request id");
        let record: ApprovalRecord =
            ManagedApprovalStoreShape::<SerializedRunState, Elicitation>::get(
                store,
                request_id,
                &scope_of(entry),
            )
            .await
            .expect("the record opens")
            .expect("a stored record");
        approvals.push(with_tenant(entry, json!({ "record": to_json(&record) })));
    }
    json!({ "runs": runs, "approvals": approvals })
}

/// Where Rust's store and opened files go: `conformance/out/` is git-ignored.
fn out() -> PathBuf {
    let folder = conformance().join("out/rust/sealed");
    std::fs::create_dir_all(&folder).expect("the out folder can be created");
    folder
}

/// The media fixture's clear records sealed with `encrypted` under its key: what the inner stores
/// then hold, in the fixture's `sealed` shape, and the records opened through `encrypted`, in its
/// `clear` shape.
fn seal_media(fixture: &Value) -> (Value, Value) {
    let none = ScopeShape::default();
    let clock: Arc<dyn Clock> = Arc::new(fixed_clock(0, 0));
    let inner_runs = Arc::new(MemoryRunStore::<Value>::managed(clock.clone()));
    let inner_talks = support::conversations(clock);
    let keys = ring(fixture);
    let runs = encrypted(
        inner_runs.clone() as Arc<dyn ManagedRunStoreShape<Value>>,
        EncryptOptions::new(keys.clone()),
    );
    let talks = encrypted(
        inner_talks.clone() as Arc<dyn ManagedConversationStoreShape>,
        EncryptOptions::new(keys),
    );
    block_on(async {
        let (mut sealed_runs, mut opened_runs) = (Vec::new(), Vec::new());
        for run in fixture["clear"]["runs"].as_array().expect("runs") {
            let record: RunRecord = serde_json::from_value(run.clone()).expect("a run record");
            let run_id = record.run_id.clone();
            ManagedRunStoreShape::<SerializedRunState>::create(&runs, record, &none)
                .await
                .expect("created");
            let held = ManagedRunStoreShape::<Value>::load(&*inner_runs, &run_id, &none).await;
            sealed_runs.push(to_json(&held.expect("loaded").expect("a record")));
            let opened =
                ManagedRunStoreShape::<SerializedRunState>::load(&runs, &run_id, &none).await;
            opened_runs.push(to_json(&opened.expect("opened").expect("a record")));
        }
        let (mut sealed_talks, mut opened_talks) = (Vec::new(), Vec::new());
        for talk in fixture["clear"]["conversations"].as_array().expect("conversations") {
            let id = talk["conversationId"].as_str().expect("an id");
            let exchanges = talk["exchanges"].as_array().expect("exchanges");
            for exchange in exchanges {
                let exchange: ConversationExchange =
                    serde_json::from_value(exchange.clone()).expect("an exchange");
                ManagedConversationStoreShape::append(&talks, id, exchange, &none)
                    .await
                    .expect("appended");
            }
            let last = exchanges.len().max(1);
            let held = ManagedConversationStoreShape::load(&*inner_talks, id, last, &none).await;
            sealed_talks
                .push(json!({ "conversationId": id, "exchanges": to_json(&held.expect("read")) }));
            let opened = ManagedConversationStoreShape::load(&talks, id, last, &none).await;
            opened_talks.push(
                json!({ "conversationId": id, "exchanges": to_json(&opened.expect("opened")) }),
            );
        }
        (
            json!({ "runs": sealed_runs, "conversations": sealed_talks }),
            json!({ "runs": opened_runs, "conversations": opened_talks }),
        )
    })
}

/// FR-PRT15: given the approval store of the sealed-store interop, when Rust seals it with
/// encrypted and writes what the inner store holds to conformance/out/rust/sealed/, then no clear
/// content is left in it and the store opens in Rust to the input; FR-PMD12: the clear records of
/// media/sealed.json, sealed the same way to media.json, hold no payload in clear and open in Rust
/// to the same records
#[test]
fn seals_the_store() {
    let input = input();
    let (inner, store) = stores(&input);
    let written = block_on(async {
        let mut runs = Vec::new();
        for entry in input["runs"].as_array().expect("runs") {
            let run_id = entry["runId"].as_str().expect("a run id");
            let state: SerializedRunState =
                serde_json::from_value(entry["state"].clone()).expect("a run state");
            let scope = scope_of(entry);
            ManagedApprovalStoreShape::<SerializedRunState, Elicitation>::save_run(
                &store, run_id, state, &scope,
            )
            .await
            .expect("saved");
            let held = ManagedApprovalStoreShape::<Value, Value>::load_run(&*inner, run_id, &scope)
                .await
                .expect("loaded")
                .expect("a stored run");
            runs.push(with_tenant(entry, json!({ "runId": run_id, "state": held.state })));
        }
        let mut approvals = Vec::new();
        for entry in input["approvals"].as_array().expect("approvals") {
            let record: ApprovalRecord =
                serde_json::from_value(entry["record"].clone()).expect("a record");
            let request_id = record.request_id.clone();
            let scope = scope_of(entry);
            ManagedApprovalStoreShape::<SerializedRunState, Elicitation>::put(
                &store, record, &scope,
            )
            .await
            .expect("put");
            let held = ManagedApprovalStoreShape::<Value, Value>::get(&*inner, &request_id, &scope)
                .await
                .expect("read")
                .expect("a stored record");
            approvals.push(with_tenant(entry, json!({ "record": to_json(&held) })));
        }
        json!({ "runs": runs, "approvals": approvals })
    });
    let text = format!("{}\n", canonical(&written));
    std::fs::write(out().join("store.json"), &text).expect("the store is written");
    let clear_text = clear_text_of(&written);
    assert!(!clear_text.contains("Ada") && !clear_text.contains("café"), "clear content in {text}");
    let reopened = block_on(opened(&input, &store));
    assert_eq!(canonical(&reopened), canonical(&clear(&input)));

    let fixture = read_json(&conformance().join("fixtures/media/sealed.json"));
    let (media, reopened) = seal_media(&fixture);
    let text = format!("{}\n", canonical(&media));
    std::fs::write(out().join("media.json"), &text).expect("the media store is written");
    for forbidden in fixture["forbidden"].as_array().expect("the forbidden texts") {
        let forbidden = forbidden.as_str().expect("a text");
        assert!(!text.contains(forbidden), "{forbidden} in clear in {text}");
    }
    assert_eq!(canonical(&reopened), canonical(&fixture["clear"]));
}

/// The text of a sealed store with every sealed envelope blanked, so that a search for clear
/// content cannot match the random letters of a ciphertext.
fn clear_text_of(value: &Value) -> String {
    canonical(&blank_sealed(value))
}

/// The value with each envelope (an object with `ct` and `iv`, or a string that holds one) blanked.
fn blank_sealed(value: &Value) -> Value {
    let sealed = |v: &Value| v.get("ct").is_some() && v.get("iv").is_some();
    match value {
        Value::Object(_) if sealed(value) => json!("<sealed>"),
        Value::Object(map) => {
            Value::Object(map.iter().map(|(k, v)| (k.clone(), blank_sealed(v))).collect())
        }
        Value::Array(items) => Value::Array(items.iter().map(blank_sealed).collect()),
        Value::String(text) => match serde_json::from_str::<Value>(text) {
            Ok(inner) if sealed(&inner) => json!("<sealed>"),
            _ => value.clone(),
        },
        _ => value.clone(),
    }
}

/// Given an envelope whose ciphertext holds "Ada" by chance, when its clear text is taken, then
/// "Ada" is not in it
#[test]
fn a_ciphertext_is_not_clear_content() {
    let envelope = json!({ "v": 1, "kid": "k", "iv": "Ada", "ct": "GquAdaC7" });
    let nested = json!({ "state": envelope, "reason": envelope.to_string() });
    assert!(!clear_text_of(&nested).contains("Ada"), "{}", clear_text_of(&nested));
}

/// Given a record whose value is clear, when its clear text is taken, then the value is in it
#[test]
fn a_clear_value_is_clear_content() {
    let record = json!({ "answeredBy": "Ada", "reason": "café", "state": { "ct": "x" } });
    let text = clear_text_of(&record);
    assert!(text.contains("Ada") && text.contains("café"), "{text}");
}

/// FR-PRT15: given the stores the reference and Python sealed, when Rust opens each and writes the
/// records to conformance/out/rust/sealed/opened-<party>.json, then they equal the input
#[test]
fn opens_the_other_stores() {
    let input = input();
    for party in OTHERS {
        let path = conformance().join(format!("out/{party}/sealed/store.json"));
        if !path.exists() {
            continue;
        }
        let sealed = read_json(&path);
        let (inner, store) = stores(&input);
        let text = block_on(async {
            for entry in sealed["runs"].as_array().expect("runs") {
                let run_id = entry["runId"].as_str().expect("a run id");
                let state = entry["state"].clone();
                ManagedApprovalStoreShape::<Value, Value>::save_run(
                    &*inner,
                    run_id,
                    state,
                    &scope_of(entry),
                )
                .await
                .expect("planted");
            }
            for entry in sealed["approvals"].as_array().expect("approvals") {
                let record: ApprovalRecordOf<Value> =
                    serde_json::from_value(entry["record"].clone()).expect("a sealed record");
                ManagedApprovalStoreShape::<Value, Value>::put(&*inner, record, &scope_of(entry))
                    .await
                    .expect("planted");
            }
            format!("{}\n", canonical(&opened(&input, &store).await))
        });
        std::fs::write(out().join(format!("opened-{party}.json")), &text)
            .expect("the opened records are written");
        assert_eq!(text, format!("{}\n", canonical(&clear(&input))), "{party}");
    }
}
