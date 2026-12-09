// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! The sealed stores of the data corpus, opened by the current Rust (ADR 0023, Q5). Each
//! published release with governance sealed the approval store of its clear input with its own
//! `encrypted`, and the corpus keeps what its inner store then held, `sealed/store.json`, with
//! that input, `sealed/input.json` (`scripts/corpus-write.ts`). Rust opens each store with the
//! input's test key: every run and record must open to the input. The `interop` stage runs this
//! file (`scripts/interop-corpus.ts rust`).

use futures::FutureExt;
use futures::executor::block_on;
use futures::future::{self, BoxFuture};
use lugos_core::{ApprovalRecord, BoxError, Clock, Elicitation, SerializedRunState};
use lugos_governance::{CurrentKey, EncryptOptions, Encrypted, KeyRing, encrypted};
use lugos_hitl::{ApprovalRecordOf, ManagedApprovalStoreShape, MemoryApprovalStore, ScopeShape};
use lugos_testing::{canonical, fixed_clock};
use serde_json::{Value, json};
use std::path::{Path, PathBuf};
use std::sync::Arc;

type Inner = Arc<MemoryApprovalStore<Value, Value>>;
type Sealed = Encrypted<dyn ManagedApprovalStoreShape<Value, Value>>;

/// The releases with governance, whose sealed store the corpus keeps.
const SEALED: [&str; 2] = ["python-0.1.0", "rust-0.1.1"];

/// The input's one test key, which opens.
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

/// `conformance/corpus/` of the repository.
fn corpus() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../conformance/corpus")
}

/// `path` as the problems name it: from the repository root.
fn name_of(path: &Path, corpus: &Path) -> String {
    let root = corpus.parent().and_then(Path::parent).expect("the corpus is two folders deep");
    path.strip_prefix(root).expect("under the root").to_string_lossy().replace('\\', "/")
}

/// A JSON file, or the reason it is not one.
fn read_json(path: &Path) -> Result<Value, String> {
    let text = std::fs::read_to_string(path).map_err(|error| error.to_string())?;
    serde_json::from_str(&text).map_err(|error| error.to_string())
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

/// An inner memory store with JSON slots and `encrypted` over it, with the input's key.
fn stores(input: &Value) -> Result<(Inner, Sealed), String> {
    let hex = input["key"]["key"].as_str().ok_or("no hex key")?;
    let mut key = [0u8; 32];
    for (at, byte) in key.iter_mut().enumerate() {
        let pair = hex.get(2 * at..2 * at + 2).ok_or("a short key")?;
        *byte = u8::from_str_radix(pair, 16).map_err(|error| error.to_string())?;
    }
    let kid = input["key"]["kid"].as_str().ok_or("no key id")?.to_owned();
    let clock: Arc<dyn Clock> = Arc::new(fixed_clock(0, 0));
    let inner = Arc::new(MemoryApprovalStore::<Value, Value>::managed(clock));
    let options = EncryptOptions::new(Arc::new(InputRing { kid, key }));
    let sealed =
        encrypted(inner.clone() as Arc<dyn ManagedApprovalStoreShape<Value, Value>>, options);
    Ok((inner, sealed))
}

/// The input's runs and records read through `store`, in the input's shape.
async fn opened(input: &Value, store: &Sealed) -> Result<Value, String> {
    let mut runs = Vec::new();
    for entry in input["runs"].as_array().ok_or("no runs")? {
        let run_id = entry["runId"].as_str().ok_or("no run id")?;
        let loaded = ManagedApprovalStoreShape::<SerializedRunState, Elicitation>::load_run(
            store,
            run_id,
            &scope_of(entry),
        )
        .await
        .map_err(|error| format!("run {run_id}: {error}"))?
        .ok_or(format!("run {run_id}: missing"))?;
        let state = serde_json::to_value(&loaded.state).map_err(|error| error.to_string())?;
        runs.push(with_tenant(entry, json!({ "runId": run_id, "state": state })));
    }
    let mut approvals = Vec::new();
    for entry in input["approvals"].as_array().ok_or("no approvals")? {
        let request_id = entry["record"]["requestId"].as_str().ok_or("no request id")?;
        let record: ApprovalRecord =
            ManagedApprovalStoreShape::<SerializedRunState, Elicitation>::get(
                store,
                request_id,
                &scope_of(entry),
            )
            .await
            .map_err(|error| format!("approval {request_id}: {error}"))?
            .ok_or(format!("approval {request_id}: missing"))?;
        let record = serde_json::to_value(&record).map_err(|error| error.to_string())?;
        approvals.push(with_tenant(entry, json!({ "record": record })));
    }
    Ok(json!({ "runs": runs, "approvals": approvals }))
}

/// The input of `folder`'s store, and the store opened by Rust.
fn open(folder: &Path) -> Result<(Value, Value), String> {
    let input = read_json(&folder.join("input.json"))?;
    let sealed = read_json(&folder.join("store.json"))?;
    let (inner, store) = stores(&input)?;
    let found = block_on(async {
        for entry in sealed["runs"].as_array().ok_or("no runs")? {
            let run_id = entry["runId"].as_str().ok_or("no run id")?;
            ManagedApprovalStoreShape::<Value, Value>::save_run(
                &*inner,
                run_id,
                entry["state"].clone(),
                &scope_of(entry),
            )
            .await
            .map_err(|error| error.to_string())?;
        }
        for entry in sealed["approvals"].as_array().ok_or("no approvals")? {
            let record: ApprovalRecordOf<Value> = serde_json::from_value(entry["record"].clone())
                .map_err(|error| error.to_string())?;
            ManagedApprovalStoreShape::<Value, Value>::put(&*inner, record, &scope_of(entry))
                .await
                .map_err(|error| error.to_string())?;
        }
        opened(&input, &store).await
    })?;
    Ok((input, found))
}

/// The problems of every sealed store of `corpus`, and the stores read without one.
fn corpus_problems(corpus: &Path) -> (Vec<String>, Vec<String>) {
    let mut releases: Vec<PathBuf> = std::fs::read_dir(corpus)
        .expect("the corpus is readable")
        .map(|entry| entry.expect("an entry").path())
        .filter(|path| path.join("sealed/store.json").exists())
        .collect();
    releases.sort();
    let mut problems = Vec::new();
    let mut read = Vec::new();
    for release in releases {
        let folder = release.join("sealed");
        let name = name_of(&folder.join("store.json"), corpus);
        match open(&folder) {
            Err(reason) => problems.push(format!("{name}: Rust could not open it ({reason})")),
            Ok((input, found)) if canonical(&found) != canonical(&clear(&input)) => {
                problems
                    .push(format!("{name}: opened by Rust, its records differ from input.json"));
            }
            Ok(_) => read.push(name),
        }
    }
    (problems, read)
}

/// Copies the folder `from` to `to`, recursively.
fn copy_folder(from: &Path, to: &Path) {
    std::fs::create_dir_all(to).expect("the folder can be created");
    for entry in std::fs::read_dir(from).expect("the folder is readable") {
        let path = entry.expect("an entry").path();
        let target = to.join(path.file_name().expect("a name"));
        if path.is_dir() {
            copy_folder(&path, &target);
        } else {
            std::fs::copy(&path, &target).expect("the file can be copied");
        }
    }
}

/// Given the sealed stores the published releases wrote under conformance/corpus/, when Rust
/// opens each with its input's key, then every run and record equals the input
#[test]
fn opens_every_store_of_the_corpus() {
    let (problems, read) = corpus_problems(&corpus());
    assert_eq!(problems, [""; 0]);
    let expected: Vec<String> = SEALED
        .iter()
        .map(|release| format!("conformance/corpus/{release}/sealed/store.json"))
        .collect();
    assert_eq!(read, expected);
}

/// Given a copy of the corpus where one sealed run's ciphertext is changed, when Rust opens that
/// store, then the problem names it
#[test]
fn names_a_store_it_cannot_open() {
    let root = std::env::temp_dir().join(format!("lugos-corpus-sealed-{}", std::process::id()));
    let planted = root.join("conformance/corpus");
    copy_folder(&corpus(), &planted);
    let path = planted.join("python-0.1.0/sealed/store.json");
    let text = std::fs::read_to_string(&path).expect("the store is readable");
    let mut store: Value = serde_json::from_str(&text).expect("the store is JSON");
    let ct = store["runs"][0]["state"]["ct"].as_str().expect("a sealed state").to_owned();
    let first = if ct.starts_with('A') { "B" } else { "A" };
    store["runs"][0]["state"]["ct"] = Value::from(format!("{first}{}", &ct[1..]));
    std::fs::write(&path, store.to_string()).expect("the store is written");
    let (problems, _) = corpus_problems(&planted);
    std::fs::remove_dir_all(&root).expect("the copy is removed");
    assert_eq!(problems.len(), 1, "{problems:?}");
    let name = "conformance/corpus/python-0.1.0/sealed/store.json: ";
    assert!(problems[0].starts_with(name), "{}", problems[0]);
}
