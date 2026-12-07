// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! FR-PRT17 (M18): every name `lib.rs` re-exports is used by a usage test (`tests/usage_*.rs`) or
//! excluded with a reason in `tests/usage/exclusions.json`, as `check-usage` reads them. This test
//! reads the files the same way, as plain words, so it fails here before the gate does.

use serde_json::Value;
use std::path::Path;

/// The words of `text`: its runs of letters, digits and underscores.
fn words(text: &str) -> Vec<&str> {
    text.split(|character: char| !(character.is_alphanumeric() || character == '_'))
        .filter(|word| !word.is_empty())
        .collect()
}

/// FR-PRT17: given the usage tests of lugos-models, when check-usage reads them, then every
/// public name is used by a usage test or excluded with a reason
#[test]
fn every_public_name_is_used_or_excluded() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR"));
    let lib = std::fs::read_to_string(root.join("src/lib.rs")).expect("lib.rs");
    let exported: Vec<&str> = lib
        .split(';')
        .filter_map(|statement| statement.trim_start().strip_prefix("pub use "))
        .flat_map(|path| {
            let leaves = path.rsplit_once('{').map_or(path, |(_, leaves)| leaves);
            let leaves = leaves.rsplit_once("::").map_or(leaves, |(_, leaf)| leaf);
            words(leaves)
        })
        .collect();
    assert!(exported.len() >= 20, "{exported:?}");
    let mut usage = String::new();
    for entry in std::fs::read_dir(root.join("tests")).expect("tests/") {
        let path = entry.expect("an entry").path();
        let name = path.file_name().and_then(|name| name.to_str()).unwrap_or_default().to_owned();
        if name.starts_with("usage_") && name.ends_with(".rs") {
            usage.push_str(&std::fs::read_to_string(&path).expect("a usage test"));
        }
    }
    let exclusions: Value = serde_json::from_str(
        &std::fs::read_to_string(root.join("tests/usage/exclusions.json"))
            .expect("exclusions.json"),
    )
    .expect("JSON");
    let used = words(&usage);
    let missing: Vec<&str> = exported
        .into_iter()
        .filter(|name| {
            !used.contains(name)
                && exclusions.get(name).and_then(Value::as_str).is_none_or(str::is_empty)
        })
        .collect();
    assert_eq!(missing, Vec::<&str>::new());
}
