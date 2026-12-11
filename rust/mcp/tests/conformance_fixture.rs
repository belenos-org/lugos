// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/mcp/test/conformance/fixture.test.ts
//!
//! FR-CF1: the vendored fixture of the official conformance suite's client scenarios. The
//! reference reads its `scenarios.ts`; Rust reads the shared fixtures written from it
//! (`conformance/fixtures/mcp/scenarios`), one per applicable scenario, each with its suite, the
//! criterion whose test ports it (its title) and its checks. The not-applicable scenarios, all
//! `auth/`, stay in the reference's module: the shared fixtures hold only what a port replays.

use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};

/// FR-CF1: given a vendored fixture of the 2026-07-28 client scenarios and their checks, with its
/// source (@modelcontextprotocol/conformance 0.2.0-alpha.12, requirements/2026-07-28.yaml and each
/// scenario’s checks), when the fixture is read, then it lists the seven non-auth scenarios as
/// applicable, each with the criterion whose test ports it and its checks, and every other
/// required scenario as not applicable with its reason
#[test]
fn the_vendored_scenarios() {
    let folder = format!("{}/../../conformance/fixtures/mcp/scenarios", env!("CARGO_MANIFEST_DIR"));
    let mut paths: Vec<_> = std::fs::read_dir(folder)
        .expect("the scenarios")
        .map(|entry| entry.expect("an entry").path())
        .collect();
    paths.sort();
    let mut criteria = BTreeMap::new();
    for path in paths.iter().filter(|path| path.extension().is_some_and(|ext| ext == "json")) {
        let fixture: Value =
            serde_json::from_str(&std::fs::read_to_string(path).expect("readable")).expect("JSON");
        let name = fixture["scenario"].as_str().expect("a scenario").to_owned();
        let title = fixture["title"].as_str().expect("a title");
        criteria.insert(name.clone(), title.split(':').next().unwrap_or_default().to_owned());
        assert_eq!(
            fixture["suite"],
            json!({
                "package": "@modelcontextprotocol/conformance",
                "version": "0.2.0-alpha.12",
                "specVersion": "2026-07-28",
            }),
            "{name}"
        );
        let checks = fixture["checks"].as_array().expect("checks");
        assert!(!checks.is_empty(), "{name}");
        let names: BTreeSet<&str> =
            checks.iter().filter_map(|check| check["name"].as_str()).collect();
        assert_eq!(names.len(), checks.len(), "{name}: check names are unique");
        for check in checks {
            assert_ne!(check["id"].as_str().unwrap_or_default(), "", "{name}");
            assert_ne!(check["name"].as_str().unwrap_or_default(), "", "{name}");
        }
    }
    let ported: BTreeMap<String, String> = [
        ("tools_call", "FR-CF2"),
        ("request-metadata", "FR-CF2"),
        ("sep-2322-client-request-state", "FR-CF3"),
        ("http-standard-headers", "FR-CF4"),
        ("http-custom-headers", "FR-CF4"),
        ("http-invalid-tool-headers", "FR-CF4"),
        ("json-schema-ref-no-deref", "FR-CF5"),
    ]
    .into_iter()
    .map(|(name, criterion)| (name.to_owned(), criterion.to_owned()))
    .collect();
    assert_eq!(criteria, ported);
    assert!(!criteria.keys().any(|name| name.starts_with("auth/")));
}
