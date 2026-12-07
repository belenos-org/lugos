// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! FR-PRT17 for lugos-context: the usage tests document the whole public API, as `check-usage`
//! requires of every crate (FR-LANG44).

use std::fs;

/// FR-PRT17: given lugos-context's public names, when its usage tests and usage exclusions are
/// read, then every name is used by a usage test or excluded with a reason
#[test]
fn every_public_name_is_used_or_excluded() {
    let root = env!("CARGO_MANIFEST_DIR");
    let lib = fs::read_to_string(format!("{root}/src/lib.rs")).expect("lib.rs");
    let names: Vec<String> = lib
        .split("pub use ")
        .skip(1)
        .flat_map(|statement| {
            let statement = statement.split(';').next().unwrap_or("");
            let leaves = statement.rsplit("::").next().unwrap_or("");
            leaves
                .split(|c: char| !(c.is_alphanumeric() || c == '_'))
                .filter(|name| !name.is_empty())
                .map(str::to_owned)
                .collect::<Vec<_>>()
        })
        .collect();
    assert!(names.len() > 10, "{names:?}");
    let mut usage = String::new();
    for entry in fs::read_dir(format!("{root}/tests")).expect("tests") {
        let path = entry.expect("an entry").path();
        let name = path.file_name().and_then(|name| name.to_str()).unwrap_or("");
        if name.starts_with("usage_") && name.ends_with(".rs") {
            usage.push_str(&fs::read_to_string(&path).expect("a usage test"));
        }
    }
    let exclusions: serde_json::Map<String, serde_json::Value> = serde_json::from_str(
        &fs::read_to_string(format!("{root}/tests/usage/exclusions.json")).expect("exclusions"),
    )
    .expect("JSON");
    let word = |name: &str| {
        usage.match_indices(name).any(|(at, _)| {
            let before = usage[..at].chars().next_back();
            let after = usage[at + name.len()..].chars().next();
            let edge = |c: Option<char>| c.is_none_or(|c| !(c.is_alphanumeric() || c == '_'));
            edge(before) && edge(after)
        })
    };
    let missing: Vec<_> = names
        .iter()
        .filter(|name| {
            let reason = exclusions.get(name.as_str()).and_then(|reason| reason.as_str());
            !word(name) && reason.is_none_or(str::is_empty)
        })
        .collect();
    assert!(missing.is_empty(), "neither used nor excluded: {missing:?}");
}
