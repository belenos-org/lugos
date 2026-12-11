// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! The reference's cassettes, read in place (ADR 0018, section 4): the wire fixture of the
//! `Cassette` type, and every text-body cassette of `@lugos/provider-http` replayed through
//! `record_replay` from its own folder. No cassette is copied under `rust/`.

mod support;

use lugos_core::HttpRequest;
use lugos_testing::{Cassette, CassetteBody, Mode, RecordReplayOptions, canonical, record_replay};
use serde_json::Value;
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

/// The repository's root.
fn root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../..")
}

/// The cassette files under `dir`, by folder, each folder's files sorted; the notes of the live
/// sessions (`observations.json`) are not cassettes.
fn folders(dir: &Path, found: &mut BTreeMap<PathBuf, Vec<PathBuf>>) {
    let mut entries: Vec<PathBuf> = std::fs::read_dir(dir)
        .expect("readable")
        .map(|entry| entry.expect("an entry").path())
        .collect();
    entries.sort();
    for path in entries {
        if path.is_dir() {
            folders(&path, found);
        } else if path.extension().is_some_and(|ext| ext == "json")
            && !path.ends_with("observations.json")
        {
            found.entry(dir.to_path_buf()).or_default().push(path);
        }
    }
}

/// The request a cassette recorded, rebuilt.
fn recorded(cassette: &Cassette) -> Option<HttpRequest> {
    match &cassette.request.body {
        CassetteBody::Text(text) => Some(HttpRequest {
            method: cassette.request.method.clone(),
            url: cassette.request.url.clone(),
            headers: Vec::new(),
            body: text.as_bytes().to_vec(),
        }),
        _ => None,
    }
}

/// FR-LANG22: given every text-body cassette of the reference's provider-http folders, when each
/// recorded request is replayed in place through record_replay from its folder, then each gets
/// its own recorded response; then a body with one changed field fails with an error naming the
/// cassette folder, the method and the URL
#[test]
fn every_text_cassette_replays_in_place_and_a_changed_body_fails() {
    let mut found = BTreeMap::new();
    folders(&root().join("typescript/packages/provider-http/test/cassettes"), &mut found);
    let mut replayed = 0;
    for (dir, files) in &found {
        let mut options = RecordReplayOptions::default();
        options.dir = dir.clone();
        options.mode = Mode::Replay;
        let replay = record_replay(options);
        for file in files {
            let text = std::fs::read_to_string(file).expect("readable");
            let cassette: Cassette = serde_json::from_str(&text).expect("a cassette");
            let Some(request) = recorded(&cassette) else { continue };
            let response = support::send(&replay, request)
                .unwrap_or_else(|error| panic!("{}: {error}", file.display()));
            assert_eq!(response.status, cassette.response.status, "{}", file.display());
            assert_eq!(response.text(), cassette.response.body, "{}", file.display());
            replayed += 1;
        }
    }
    // The 124 text-body cassettes at the pin; the two multipart ones are replayed in T16b.
    assert_eq!(replayed, 124);

    let dir = root().join("typescript/packages/provider-http/test/cassettes/auth-retry-503");
    let text =
        std::fs::read_to_string(dir.join("001-post-v1-chat-completions.json")).expect("readable");
    let cassette: Cassette = serde_json::from_str(&text).expect("a cassette");
    let CassetteBody::Text(body) = &cassette.request.body else { panic!("a text body") };
    let mut changed: Value = serde_json::from_str(body).expect("a JSON body");
    changed["model"] = Value::from("another-model");
    let mut options = RecordReplayOptions::default();
    options.dir = dir.clone();
    let request = HttpRequest {
        method: "POST".to_owned(),
        url: cassette.request.url.clone(),
        headers: Vec::new(),
        body: changed.to_string().into_bytes(),
    };
    let error = support::send(&record_replay(options), request).expect_err("no cassette matches");
    assert_eq!(
        error.to_string(),
        format!(
            "recordReplay: no cassette in {} matches POST https://api.example.invalid/v1/chat/completions",
            dir.display()
        )
    );
}

/// FR-LANG20: given every case of the wire fixture cassette.json, when each is deserialized with
/// serde_json into Cassette and serialized back, then its canonical text is unchanged
#[test]
fn every_cassette_wire_case_round_trips() {
    let text = std::fs::read_to_string(root().join("conformance/fixtures/wire/cassette.json"))
        .expect("readable");
    let fixture: Value = serde_json::from_str(&text).expect("JSON");
    let cases = fixture["cases"].as_array().expect("cases");
    assert_eq!(cases.len(), 2);
    for case in cases {
        let value: Value =
            serde_json::from_str(case["json"].as_str().expect("json")).expect("JSON");
        let cassette: Cassette = serde_json::from_value(value.clone()).expect("a cassette");
        let written = serde_json::to_value(&cassette).expect("serializable");
        assert_eq!(canonical(&written), canonical(&value), "{}", case["name"]);
    }
}
