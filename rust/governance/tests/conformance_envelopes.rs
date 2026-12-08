// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! FR-PRT12 (M18; ADR 0021, sections 3 and 6): the envelopes of
//! `conformance/fixtures/governance/envelopes.json`, written by the reference. Each value is
//! sealed at its place through `encrypted`, over a store that holds one record as JSON and accepts
//! any scope (the memory stores refuse the empty-string tenant); since no API accepts an IV, the
//! test reads the IV from the envelope, recomputes the ciphertext of the fixture's plaintext with
//! `Aes256Gcm` and the fixture's associated data, and compares the rest of the envelope with the
//! fixture's byte for byte. Each fixture envelope, lenient ones included, is then put at its place
//! and opened; each tampered one fails with its code. The case marked `d9` holds an object whose
//! keys the reference keeps unsorted: Rust seals its keys sorted (divergence D-42), so only its
//! opening is compared. A plaintext that authenticates at its place but is not JSON, sealed here
//! by hand, fails with `store_decrypt_failed` too; no failure keeps a source error, and neither its
//! `Display` nor its `Debug` text holds the plaintext.

mod support;

use aes_gcm::aead::{Aead, Payload};
use aes_gcm::{Aes256Gcm, KeyInit, Nonce};
use futures::FutureExt;
use futures::executor::block_on;
use futures::future::{self, BoxFuture};
use lugos_core::{
    ApprovalUpdate, BoxError, ConversationExchange, Created, Lease, RecordLease, Written, json_text,
};
use lugos_governance::{EncryptOptions, ManagedConversationStoreShape, encrypted};
use lugos_hitl::{
    AcquiredOf, ApprovalRecordOf, ApprovalWriteOf, Deleted, LifecycleShape, ListQueryShape,
    ManagedApprovalStoreShape, ManagedRunStoreShape, Page, PruneQueryShape, RunClaimOf,
    RunRecordOf, RunWriteOf, ScopeShape, StoredRunOf,
};
use serde_json::{Value, json};
use std::sync::{Arc, Mutex};
use support::from_json;
use support::keys::{Ring, code, fixture, hex, unbase64url};

type Out<'a, T> = BoxFuture<'a, Result<T, BoxError>>;

/// A store of each kind that holds one record, as JSON, whatever the scope.
#[derive(Default)]
struct Held(Mutex<Value>);

impl Held {
    fn keep<T: serde::Serialize>(&self, value: &T) {
        *self.0.lock().expect("unpoisoned") = serde_json::to_value(value).expect("JSON");
    }

    fn read<T: serde::de::DeserializeOwned>(&self) -> T {
        from_json(self.0.lock().expect("unpoisoned").clone())
    }

    fn ready<'a, T: Send + 'a>(value: T) -> Out<'a, T> {
        future::ready(Ok(value)).boxed()
    }
}

impl LifecycleShape for Held {
    fn delete<'a>(&'a self, _: &'a str, _: &'a ScopeShape) -> Out<'a, Deleted> {
        Self::ready(Deleted::Missing)
    }

    fn prune<'a>(&'a self, _: &'a PruneQueryShape, _: &'a ScopeShape) -> Out<'a, Vec<String>> {
        Self::ready(vec![])
    }

    fn list<'a>(&'a self, _: &'a ListQueryShape, _: &'a ScopeShape) -> Out<'a, Page> {
        Self::ready(Page::default())
    }
}

impl ManagedRunStoreShape<Value> for Held {
    fn create<'a>(&'a self, record: RunRecordOf<Value>, _: &'a ScopeShape) -> Out<'a, Created> {
        self.keep(&record);
        Self::ready(Created::Ok)
    }

    fn load<'a>(&'a self, _: &'a str, _: &'a ScopeShape) -> Out<'a, Option<RunRecordOf<Value>>> {
        Self::ready(Some(self.read()))
    }

    fn acquire<'a>(
        &'a self,
        _: &'a str,
        _: u64,
        _: RecordLease,
        _: u64,
        _: &'a ScopeShape,
    ) -> Out<'a, AcquiredOf<Value>> {
        Self::ready(AcquiredOf::Missing)
    }

    fn write<'a>(
        &'a self,
        _: &'a str,
        _: Lease,
        _: RunWriteOf<Value>,
        _: &'a ScopeShape,
    ) -> Out<'a, Written> {
        Self::ready(Written::Lost)
    }
}

impl ManagedApprovalStoreShape<Value, Value> for Held {
    fn save_run<'a>(&'a self, _: &'a str, state: Value, _: &'a ScopeShape) -> Out<'a, ()> {
        self.keep(&json!({ "state": state }));
        Self::ready(())
    }

    fn load_run<'a>(
        &'a self,
        _: &'a str,
        _: &'a ScopeShape,
    ) -> Out<'a, Option<StoredRunOf<Value>>> {
        let state = self.read::<Value>()["state"].clone();
        Self::ready(Some(StoredRunOf { state, version: 0, claimed: false }))
    }

    fn claim_run<'a>(
        &'a self,
        _: &'a str,
        _: u64,
        _: &'a ScopeShape,
    ) -> Out<'a, RunClaimOf<Value>> {
        Self::ready(RunClaimOf::Missing)
    }

    fn put<'a>(
        &'a self,
        record: ApprovalRecordOf<Value>,
        _: &'a ScopeShape,
    ) -> Out<'a, ApprovalWriteOf<Value>> {
        self.keep(&record);
        Self::ready(ApprovalWriteOf::Ok(record))
    }

    fn get<'a>(
        &'a self,
        _: &'a str,
        _: &'a ScopeShape,
    ) -> Out<'a, Option<ApprovalRecordOf<Value>>> {
        Self::ready(Some(self.read()))
    }

    fn answer<'a>(
        &'a self,
        _: &'a str,
        _: u64,
        _: ApprovalUpdate,
        _: &'a ScopeShape,
    ) -> Out<'a, Option<ApprovalWriteOf<Value>>> {
        Self::ready(None)
    }

    fn pending_for<'a>(
        &'a self,
        _: Option<&'a str>,
        _: &'a ScopeShape,
    ) -> Out<'a, Vec<ApprovalRecordOf<Value>>> {
        Self::ready(vec![])
    }

    fn for_run<'a>(
        &'a self,
        _: &'a str,
        _: &'a ScopeShape,
    ) -> Out<'a, Vec<ApprovalRecordOf<Value>>> {
        Self::ready(vec![])
    }
}

impl ManagedConversationStoreShape for Held {
    fn load<'a>(
        &'a self,
        _: &'a str,
        _: usize,
        _: &'a ScopeShape,
    ) -> Out<'a, Vec<ConversationExchange>> {
        Self::ready(vec![self.read()])
    }

    fn append<'a>(
        &'a self,
        _: &'a str,
        exchange: ConversationExchange,
        _: &'a ScopeShape,
    ) -> Out<'a, ()> {
        self.keep(&exchange);
        Self::ready(())
    }
}

/// The fixture's keys, current `kid`.
fn ring(fixture: &Value, kid: &str) -> Arc<Ring> {
    let keys: Vec<(String, [u8; 32])> = fixture["keys"]
        .as_array()
        .expect("keys")
        .iter()
        .map(|key| {
            let bytes = hex(key["key"].as_str().expect("hex")).try_into().expect("32 bytes");
            (key["kid"].as_str().expect("kid").to_owned(), bytes)
        })
        .collect();
    let keys: Vec<(&str, [u8; 32])> = keys.iter().map(|(id, key)| (id.as_str(), *key)).collect();
    Ring::new(&keys, kid)
}

/// One place of the fixture.
struct Place {
    kind: String,
    id: String,
    field: String,
    scope: ScopeShape,
}

impl Place {
    fn of(case: &Value) -> Self {
        let place = &case["place"];
        let text = |name: &str| place[name].as_str().expect("a string").to_owned();
        Self {
            kind: text("kind"),
            id: text("id"),
            field: text("field"),
            scope: from_json(json!({ "tenant": place["tenant"] })),
        }
    }

    /// Whether the slot holds the envelope's JSON text rather than the envelope object.
    fn text_slot(&self) -> bool {
        ["reason", "requestReason"].contains(&self.field.as_str())
            || self.field.starts_with("input:")
    }

    fn pointer(&self) -> String {
        match (self.kind.as_str(), self.field.as_str()) {
            ("run", "state") | ("approval", "state") => "/state".to_owned(),
            ("run", "end") => "/end/output".to_owned(),
            ("run", _) => "/journal/0/outcome/value".to_owned(),
            ("conversation", field) => format!("/{}", field.split(':').next().unwrap_or("")),
            (_, field) => format!("/{field}"),
        }
    }

    /// Seals `value` at this place through `encrypted` over a held store: the held record.
    fn seal(&self, held: &Arc<Held>, ring: &Arc<Ring>, value: Value) -> Value {
        let options = EncryptOptions::new(ring.clone());
        let (id, scope) = (self.id.as_str(), &self.scope);
        block_on(async {
            match (self.kind.as_str(), self.field.as_str()) {
                ("run", field) => {
                    let store = encrypted(held.clone() as Arc<dyn ManagedRunStoreShape<Value>>, options);
                    let mut record = json!({ "runId": id, "state": null, "status": "running", "version": 0, "journal": [] });
                    if field == "state" {
                        record["state"] = value;
                    } else if field == "end" {
                        record["end"] = json!({ "stopReason": "end", "output": value });
                    } else {
                        let key = field.trim_start_matches("journal:");
                        record["journal"] = json!([{ "key": key, "outcome": { "type": "returned", "value": value } }]);
                    }
                    let record: RunRecordOf<Value> = from_json(record);
                    ManagedRunStoreShape::<Value>::create(&store, record, scope).await.map(|_| ())
                }
                ("approval", "state") => {
                    let store = encrypted(held.clone() as Arc<dyn ManagedApprovalStoreShape<Value, Value>>, options);
                    ManagedApprovalStoreShape::<Value, Value>::save_run(&store, id, value, scope).await
                }
                ("approval", field) => {
                    let store = encrypted(held.clone() as Arc<dyn ManagedApprovalStoreShape<Value, Value>>, options);
                    let mut record = json!({
                        "requestId": id, "runId": "r", "assignees": [], "createdAt": 0,
                        "expiresAt": 1, "status": "pending", "version": 0,
                    });
                    record[field] = value;
                    let record: ApprovalRecordOf<Value> = from_json(record);
                    ManagedApprovalStoreShape::<Value, Value>::put(&store, record, scope).await.map(|_| ())
                }
                (_, field) => {
                    let store = encrypted(held.clone() as Arc<dyn ManagedConversationStoreShape>, options);
                    let (slot, run_id) = field.split_once(':').expect("a run id");
                    let mut exchange = json!({ "runId": run_id, "input": "", "output": null });
                    exchange[slot] = value;
                    store.append(id, from_json(exchange), scope).await
                }
            }
        })
        .expect("sealed");
        held.0.lock().expect("unpoisoned").clone()
    }

    /// Puts `envelope`, a JSON text, at this place of a record sealed here, and opens it.
    fn open(&self, ring: &Arc<Ring>, envelope: &str) -> Result<Value, BoxError> {
        let held = Arc::new(Held::default());
        let placeholder = if self.text_slot() { json!("") } else { json!(0) };
        let mut record = self.seal(&held, ring, placeholder);
        *record.pointer_mut(&self.pointer()).expect("the slot") = if self.text_slot() {
            Value::String(envelope.to_owned())
        } else {
            serde_json::from_str(envelope).expect("an envelope object")
        };
        *held.0.lock().expect("unpoisoned") = record;
        let options = EncryptOptions::new(ring.clone());
        let (id, scope) = (self.id.as_str(), &self.scope);
        let read = block_on(async {
            Ok::<Value, BoxError>(match (self.kind.as_str(), self.field.as_str()) {
                ("run", _) => {
                    let store =
                        encrypted(held.clone() as Arc<dyn ManagedRunStoreShape<Value>>, options);
                    let loaded = ManagedRunStoreShape::<Value>::load(&store, id, scope).await?;
                    serde_json::to_value(loaded.expect("a record"))?
                }
                ("approval", "state") => {
                    let store = encrypted(
                        held.clone() as Arc<dyn ManagedApprovalStoreShape<Value, Value>>,
                        options,
                    );
                    let stored =
                        ManagedApprovalStoreShape::<Value, Value>::load_run(&store, id, scope)
                            .await?;
                    json!({ "state": stored.expect("a stored run").state })
                }
                ("approval", _) => {
                    let store = encrypted(
                        held.clone() as Arc<dyn ManagedApprovalStoreShape<Value, Value>>,
                        options,
                    );
                    let found =
                        ManagedApprovalStoreShape::<Value, Value>::get(&store, id, scope).await?;
                    serde_json::to_value(found.expect("a record"))?
                }
                _ => {
                    let store =
                        encrypted(held.clone() as Arc<dyn ManagedConversationStoreShape>, options);
                    serde_json::to_value(&store.load(id, 1, scope).await?[0])?
                }
            })
        })?;
        Ok(read.pointer(&self.pointer()).cloned().unwrap_or(Value::Null))
    }
}

/// The envelope a slot holds, as its JSON text written in the reference's field order.
fn envelope_text(slot: &Value) -> String {
    let envelope = match slot {
        Value::String(text) => serde_json::from_str(text).expect("JSON text"),
        object => object.clone(),
    };
    let keys: Vec<&String> = envelope.as_object().expect("an object").keys().collect();
    assert_eq!(keys.len(), 4, "{envelope}");
    let field = |name: &str| serde_json::to_string(&envelope[name]).expect("JSON");
    format!(
        r#"{{"v":{},"kid":{},"iv":{},"ct":{}}}"#,
        field("v"),
        field("kid"),
        field("iv"),
        field("ct")
    )
}

/// FR-PRT12: given the envelope fixtures, including an empty-string tenant, non-ASCII kid and id,
/// and envelopes the reference opens although padded, spaced or in the standard alphabet, when
/// Rust opens each envelope with the fixture key and seals each fixture value, and the test
/// recomputes ct with the envelope's own IV, then opening yields the fixture value, the
/// recomputed ct equals the envelope's and the rest of the envelope equals the fixture's byte for
/// byte, and each tampered case yields its fixture error code, never plaintext
#[test]
fn envelopes() {
    let envelopes = fixture("envelopes.json");
    let cases = |name: &str| envelopes[name].as_array().expect("cases").clone();
    for case in cases("sealed") {
        let name = case["name"].as_str().expect("a name");
        let place = Place::of(&case);
        let kid = case["kid"].as_str().expect("kid");
        let ring = ring(&envelopes, kid);
        let plaintext = case["plaintext"].as_str().expect("plaintext");
        let value: Value = serde_json::from_str(plaintext).expect("JSON");
        let envelope = case["envelope"].as_str().expect("an envelope");
        assert_eq!(place.open(&ring, envelope).ok(), Some(value.clone()), "{name}: opened");

        let held = Arc::new(Held::default());
        let record = place.seal(&held, &ring, value.clone());
        let slot = record.pointer(&place.pointer()).expect("the slot").clone();
        assert_eq!(slot.is_string(), place.text_slot(), "{name}: the slot's form");
        let written = envelope_text(&slot);
        let sealed: Value = serde_json::from_str(&written).expect("JSON");
        let (iv, ct) = (sealed["iv"].as_str().expect("iv"), sealed["ct"].as_str().expect("ct"));
        assert!(iv.len() == 16 && !ct.contains(['=', '+', '/']), "{name}: base64url, unpadded");
        let mut expected: Value = serde_json::from_str(envelope).expect("JSON");
        expected["iv"] = json!(iv);
        expected["ct"] = json!(ct);
        assert_eq!(written, envelope_text(&expected), "{name}: the envelope");
        let key = ring_key(&envelopes, kid);
        let plaintext = if case["d9"] == true { json_text(&value) } else { plaintext.to_owned() };
        let aad = case["aad"].as_str().expect("aad");
        let iv = Nonce::try_from(unbase64url(iv).as_slice()).expect("12 bytes");
        let payload = Payload { msg: plaintext.as_bytes(), aad: aad.as_bytes() };
        let recomputed = Aes256Gcm::new(&key.into()).encrypt(&iv, payload).expect("sealed");
        assert_eq!(unbase64url(ct), recomputed, "{name}: the ciphertext");
    }
    for case in cases("lenient") {
        let ring = ring(&envelopes, "k1");
        let value: Value =
            serde_json::from_str(case["plaintext"].as_str().expect("text")).expect("JSON");
        let envelope = case["envelope"].as_str().expect("an envelope");
        assert_eq!(Place::of(&case).open(&ring, envelope).ok(), Some(value), "{}", case["name"]);
    }
    let tampered = cases("tampered");
    assert_eq!(tampered.len(), 20);
    for case in tampered {
        let ring = ring(&envelopes, "k1");
        let opened = Place::of(&case).open(&ring, case["envelope"].as_str().expect("text"));
        let error = opened.expect_err(case["name"].as_str().expect("a name"));
        assert_eq!(code(&error), case["code"].as_str(), "{}: {error}", case["name"]);
        holds_nothing(&error, &[TAMPERED_VALUE], &format!("{}", case["name"]));
    }
}

/// The value the reference's generator seals for the tampered cases (`JSON.stringify('tamper')`,
/// `scripts/conformance/wave3/envelopes.ts`).
const TAMPERED_VALUE: &str = "tamper";

/// Checks that `error` keeps no underlying error as its source, and that neither its `Display`
/// nor its `Debug` text holds any of `secrets`.
fn holds_nothing(error: &BoxError, secrets: &[&str], at: &str) {
    assert!(std::error::Error::source(&**error).is_none(), "{at}: a source in {error:?}");
    for text in [format!("{error}"), format!("{error:?}")] {
        for secret in secrets {
            assert!(!text.contains(secret), "{at}: {secret:?} in {text:?}");
        }
    }
}

/// The unpadded base64url text of `bytes`.
fn base64url(bytes: &[u8]) -> String {
    const ALPHABET: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    let (mut text, mut word, mut bits) = (String::new(), 0u32, 0);
    for byte in bytes {
        word = (word << 8) | u32::from(*byte);
        bits += 8;
        while bits >= 6 {
            bits -= 6;
            text.push(char::from(ALPHABET[((word >> bits) & 63) as usize]));
        }
    }
    if bits > 0 {
        text.push(char::from(ALPHABET[((word << (6 - bits)) & 63) as usize]));
    }
    text
}

/// The JSON text of an envelope of `kid` and `iv` sealing `plaintext` with `key` and `aad`.
fn sealed_by_hand(key: [u8; 32], kid: &str, iv: &[u8], aad: &str, plaintext: &[u8]) -> String {
    let nonce = Nonce::try_from(iv).expect("12 bytes");
    let payload = Payload { msg: plaintext, aad: aad.as_bytes() };
    let ct = Aes256Gcm::new(&key.into()).encrypt(&nonce, payload).expect("sealed");
    let field = |text: &str| serde_json::to_string(text).expect("JSON");
    format!(
        r#"{{"v":1,"kid":{},"iv":{},"ct":{}}}"#,
        field(kid),
        field(&base64url(iv)),
        field(&base64url(&ct))
    )
}

/// Given each place of the envelope fixtures, its key, IV and associated data, and plaintexts
/// sealed there by hand with Aes256Gcm that authenticate but are not JSON, one of them not UTF-8,
/// each holding a sentinel secret, when Rust opens each, then it fails with
/// store_decrypt_failed, with no source error, and neither its Display nor its Debug text holds
/// the sentinel
#[test]
fn authenticated_plaintexts_that_are_not_json_fail_without_their_content() {
    const SENTINEL: &str = "SENTINEL-7f3a-do-not-leak";
    let envelopes = fixture("envelopes.json");
    for case in envelopes["sealed"].as_array().expect("cases") {
        let name = case["name"].as_str().expect("a name");
        let place = Place::of(case);
        let kid = case["kid"].as_str().expect("kid");
        let (ring, key) = (ring(&envelopes, kid), ring_key(&envelopes, kid));
        let iv = hex(case["iv"].as_str().expect("iv"));
        let aad = case["aad"].as_str().expect("aad");
        // The same construction opens the fixture's own plaintext: the envelope is well formed and
        // authenticated at this place, so only its plaintext fails below.
        let plaintext = case["plaintext"].as_str().expect("plaintext");
        let value: Value = serde_json::from_str(plaintext).expect("JSON");
        let own = sealed_by_hand(key, kid, &iv, aad, plaintext.as_bytes());
        assert_eq!(place.open(&ring, &own).ok(), Some(value), "{name}: the construction");

        let (prose, not_utf8) =
            (format!("{SENTINEL} is not JSON"), [SENTINEL.as_bytes(), &[0xff, 0xfe]].concat());
        let texts: [&[u8]; 3] = [prose.as_bytes(), &not_utf8, SENTINEL.as_bytes()];
        for text in texts {
            let envelope = sealed_by_hand(key, kid, &iv, aad, text);
            let error = place.open(&ring, &envelope).expect_err(name);
            assert_eq!(code(&error), Some("store_decrypt_failed"), "{name}: {error}");
            holds_nothing(&error, &[SENTINEL], name);
        }
    }
}

fn ring_key(fixture: &Value, kid: &str) -> [u8; 32] {
    let keys = fixture["keys"].as_array().expect("keys");
    let key = keys.iter().find(|key| key["kid"] == kid).expect("the key");
    hex(key["key"].as_str().expect("hex")).try_into().expect("32 bytes")
}
