// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/a2a/test/conformance/fixture.test.ts
//!
//! FR-ACF1: the vendored fixture of the A2A client tests and requirements that M7 ports offline.
//! ACTS, draft, and the TCK's client requirements (ADR 0011, section 11): the fixture lists the
//! applicable ones, each with the criterion whose test ports it and the adaptations lugos makes,
//! and the one that does not apply, with its reason.

mod support;

use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};
use support::fixture::{applicable, entries, fixture, served};

/// The applicable entries and the criteria of the M7 specification that port them.
const PORTED: [(&str, &str); 11] = [
    ("CLIENT-PARSE-001", "FR-ACF2"),
    ("CLIENT-PARSE-002", "FR-ACF2"),
    ("CLIENT-PARSE-003", "FR-ACF2"),
    ("CLIENT-PARSE-004", "FR-ACF2"),
    ("CLIENT-PARSE-005", "FR-ACF2"),
    ("CLIENT-PARSE-006", "FR-ACF2"),
    ("CLIENT-CAP-001", "FR-ACF3"),
    ("CORE-MULTI-001", "FR-A2A8"),
    ("VER-CLIENT-001", "FR-ACF3"),
    ("VER-CLIENT-002", "FR-ACF3"),
    ("CARD-CLIENT-001", "FR-ACF3"),
];

/// The adaptations each entry needs (ADR 0011, section 11); every other entry needs none.
fn adapted(id: &str) -> Value {
    match id {
        "CLIENT-PARSE-001" | "CLIENT-PARSE-002" | "CLIENT-PARSE-005" => json!(["jsonRpcId"]),
        "CLIENT-PARSE-003" | "CLIENT-PARSE-006" => {
            json!(["jsonRpcId", "getTaskAsSendMessage", "wrapTask"])
        }
        "CLIENT-PARSE-004" => json!(["jsonRpcId", "getTaskAsSendMessage"]),
        "VER-CLIENT-002" => json!(["servedPatchVersion"]),
        _ => json!([]),
    }
}

/// FR-ACF1: given a vendored fixture of the A2A client tests and requirements, with their sources
/// (ACTS, draft, a2aproject/a2a-itk at 604239c697, scenarios/acts/client-parsing.acts.yaml,
/// mirrored from the open pull requests #1882 and #2227 of a2aproject/A2A; the TCK,
/// a2aproject/a2a-tck at 5e6f37c2d3, tck/requirements/versioning.py and agent_card.py), when the
/// fixture is read, then it lists CLIENT-PARSE-001 to -006, CLIENT-CAP-001, CORE-MULTI-001,
/// VER-CLIENT-001, VER-CLIENT-002 and CARD-CLIENT-001 as applicable, each marked draft or released
/// and with the criterion whose test ports it, CLIENT-AUTH-001 as not applicable with its reason,
/// and each adaptation named on its entry
#[test]
fn fixture_lists_the_client_tests() {
    let all = fixture();
    let (acts, tck) = (&all["sources"]["acts"], &all["sources"]["tck"]);
    let pick = |source: &Value, keys: &[&str]| -> Value {
        keys.iter().map(|key| ((*key).to_owned(), source[*key].clone())).collect()
    };
    assert_eq!(
        pick(acts, &["repository", "commit", "clientParsing", "multiTurn", "status"]),
        json!({
            "repository": "a2aproject/a2a-itk",
            "commit": "604239c697",
            "clientParsing": "scenarios/acts/client-parsing.acts.yaml",
            "multiTurn": "scenarios/acts/multi-turn.acts.yaml",
            "status": "draft",
        })
    );
    let mirror = acts["mirrorOf"].as_str().unwrap_or_default();
    assert!(mirror.contains("#1882") && mirror.contains("#2227"), "{mirror}");
    assert_eq!(
        pick(tck, &["repository", "commit", "versioning", "agentCard", "status"]),
        json!({
            "repository": "a2aproject/a2a-tck",
            "commit": "5e6f37c2d3",
            "versioning": "tck/requirements/versioning.py",
            "agentCard": "tck/requirements/agent_card.py",
            "status": "released",
        })
    );

    let listed = entries();
    let ids: BTreeSet<&str> = listed.iter().filter_map(|entry| entry["id"].as_str()).collect();
    assert_eq!(ids.len(), listed.len());
    let ported: Vec<&Value> = listed.iter().filter(|entry| entry["applicable"] == true).collect();
    let criteria: BTreeMap<String, String> = ported
        .iter()
        .map(|entry| {
            (
                entry["id"].as_str().unwrap_or_default().to_owned(),
                entry["criterion"].as_str().unwrap_or_default().to_owned(),
            )
        })
        .collect();
    let expected: BTreeMap<String, String> =
        PORTED.iter().map(|(id, c)| ((*id).to_owned(), (*c).to_owned())).collect();
    assert_eq!(criteria, expected);
    for entry in &listed {
        let from_acts =
            entry["at"]["file"].as_str().unwrap_or_default().starts_with("scenarios/acts/");
        assert_eq!(
            entry["status"],
            if from_acts { "draft" } else { "released" },
            "{}",
            entry["id"]
        );
        assert_ne!(entry["title"].as_str().unwrap_or_default(), "", "{}", entry["id"]);
        assert!(entry["at"]["line"].as_u64().unwrap_or_default() > 0, "{}", entry["id"]);
    }

    let skipped: Vec<&Value> = listed.iter().filter(|entry| entry["applicable"] == false).collect();
    assert_eq!(
        skipped.iter().map(|entry| entry["id"].clone()).collect::<Vec<_>>(),
        [json!("CLIENT-AUTH-001")]
    );
    assert!(skipped[0]["reason"].as_str().unwrap_or_default().contains("no extended card"));

    for entry in ported {
        let id = entry["id"].as_str().unwrap_or_default();
        assert_eq!(entry["adaptations"], adapted(id), "{id}");
        for adaptation in entry["adaptations"].as_array().cloned().unwrap_or_default() {
            let named = &all["adaptations"][adaptation.as_str().unwrap_or_default()];
            assert_ne!(named.as_str().unwrap_or_default(), "", "{id}");
        }
        if id.starts_with("CLIENT-PARSE-") {
            assert_eq!(entry["payload"]["id"], format!("req-{}", &id[id.len() - 3..]), "{id}");
        } else {
            assert!(entry.get("payload").is_none(), "{id}");
            assert_ne!(entry["how"].as_str().unwrap_or_default(), "", "{id}");
        }
    }

    let golden = applicable("CLIENT-PARSE-003");
    assert_eq!(served(&golden)["result"], json!({ "task": golden["payload"]["result"] }));
    let plain = applicable("CLIENT-PARSE-001");
    assert_eq!(served(&plain), plain["payload"]);
}
