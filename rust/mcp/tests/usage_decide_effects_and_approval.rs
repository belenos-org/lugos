// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/mcp/test/usage/decide-effects-and-approval.test.ts
//!
//! Task: decide what a server's tools may do: their effects, which wait for approval, which are
//! kept. The whole table of annotations, with the `trust`, `effects`, `needs_approval` and
//! `include` options.

mod support;

use futures::executor::block_on;
use lugos_core::{Effect, Tool, ToolContext};
use lugos_mcp::{
    ApprovalFn, InfoFn, McpConnection, McpError, McpOptions, McpToolInfo, NeedsApproval,
    connect_mcp,
};
use serde_json::{Map, Value, json};
use std::collections::BTreeMap;
use std::sync::{Arc, Mutex};
use support::{McpServer, tool};

const URL: &str = "http://ops.test/mcp";
const NAMES: [&str; 7] = ["ro", "ro_idem", "closed", "closed_idem", "open", "open_idem", "bare"];

fn annotations() -> Vec<(&'static str, Value)> {
    vec![
        ("ro", json!({ "readOnlyHint": true })),
        ("ro_idem", json!({ "readOnlyHint": true, "idempotentHint": true })),
        ("closed", json!({ "readOnlyHint": false, "openWorldHint": false })),
        ("closed_idem", json!({ "openWorldHint": false, "idempotentHint": true })),
        ("open", json!({ "title": "Open", "openWorldHint": true, "destructiveHint": false })),
        ("open_idem", json!({ "idempotentHint": true })),
    ]
}

/// A server declaring each combination of annotations, and one tool without any.
fn ops() -> Arc<McpServer> {
    let mut listed: Vec<Value> = annotations()
        .into_iter()
        .map(|(name, hints)| {
            tool(name, Some(&format!("The {name} tool.")), json!({ "annotations": hints }))
        })
        .collect();
    listed.push(tool("bare", Some("No annotations."), json!({ "title": "Bare" })));
    Arc::new(McpServer::new("ops", listed))
}

/// What the server declares about each tool, as `include`, `trust` and `needs_approval` see it:
/// the MCP name, without the prefix, and the annotations (empty when there are none).
fn declared() -> Vec<McpToolInfo> {
    let mut infos: Vec<McpToolInfo> = annotations()
        .into_iter()
        .map(|(name, hints)| {
            let mut info = McpToolInfo::default();
            info.name = name.to_owned();
            info.description = Some(format!("The {name} tool."));
            info.annotations = hints.as_object().cloned().unwrap_or_default();
            info
        })
        .collect();
    let mut bare = McpToolInfo::default();
    bare.name = "bare".to_owned();
    bare.title = Some("Bare".to_owned());
    bare.description = Some("No annotations.".to_owned());
    infos.push(bare);
    infos
}

fn listed(adjust: impl FnOnce(&mut McpOptions)) -> Result<McpConnection, McpError> {
    let mut options = McpOptions::new(URL, ops());
    adjust(&mut options);
    let connection = block_on(connect_mcp(options))?;
    connection.close();
    Ok(connection)
}

/// Each tool as (name, effect, idempotent).
fn effects(connection: &McpConnection) -> Vec<(String, Effect, bool)> {
    connection
        .tools
        .iter()
        .map(|tool| (tool.spec().name, tool.effect(), tool.idempotent()))
        .collect()
}

fn row(name: &str, effect: Effect, idempotent: bool) -> (String, Effect, bool) {
    (name.to_owned(), effect, idempotent)
}

/// An `InfoFn` recording what it sees into `saw` and answering `decide`.
fn recording(saw: &Arc<Mutex<Vec<McpToolInfo>>>, decide: fn(&McpToolInfo) -> bool) -> InfoFn {
    let saw = saw.clone();
    Arc::new(move |info: &McpToolInfo| {
        saw.lock().expect("unpoisoned").push(info.clone());
        decide(info)
    })
}

fn needs(tool: &Arc<dyn Tool>) -> bool {
    let ctx = ToolContext::new(Arc::new(()), 1, "c1".to_owned(), "k1".to_owned());
    block_on(tool.needs_approval(&json!({}), &ctx)).expect("a decision")
}

/// FR-MCP2: given a server declaring each combination of annotations, when connectMcp lists it with each trust, effects and needsApproval, then untrusted tools are external, trusted ones follow their hints, effects wins, an unknown effects key is refused, and hooks see McpToolInfo without the prefix
#[test]
fn fr_mcp2_effects_trust_and_approval() {
    use Effect::{External, Read, Write};
    // trust defaults to never: whatever the server claims, its tools are external.
    let untrusted: Vec<_> = NAMES.iter().map(|name| row(name, External, false)).collect();
    assert_eq!(effects(&listed(|_| {}).expect("listed")), untrusted);
    let never = listed(|options| options.trust = Some(Arc::new(|_: &McpToolInfo| false)));
    assert_eq!(effects(&never.expect("listed")), untrusted);

    // A trusted server's hints decide: readOnlyHint gives Read, openWorldHint false gives Write,
    // and idempotentHint makes a tool that is not read-only idempotent.
    let trusted = listed(|options| options.trust = Some(Arc::new(|_: &McpToolInfo| true)));
    assert_eq!(
        effects(&trusted.expect("listed")),
        [
            row("ro", Read, false),
            row("ro_idem", Read, false),
            row("closed", Write, false),
            row("closed_idem", Write, true),
            row("open", External, false),
            row("open_idem", External, true),
            row("bare", External, false),
        ]
    );

    // A predicate trusts some tools only; with a prefix, it still sees the server's names.
    let trust_saw = Arc::default();
    let closed_only = listed(|options| {
        options.prefix = "ops_".to_owned();
        options.trust = Some(recording(&trust_saw, |info| info.name.starts_with("closed")));
    });
    assert_eq!(
        effects(&closed_only.expect("listed")),
        [
            row("ops_ro", External, false),
            row("ops_ro_idem", External, false),
            row("ops_closed", Write, false),
            row("ops_closed_idem", Write, true),
            row("ops_open", External, false),
            row("ops_open_idem", External, false),
            row("ops_bare", External, false),
        ]
    );
    assert_eq!(*trust_saw.lock().expect("unpoisoned"), declared());

    // effects pins a tool you know, by its MCP name, whatever the trust and the prefix.
    for trust in [true, false] {
        let pinned = listed(|options| {
            options.trust = Some(Arc::new(move |_: &McpToolInfo| trust));
            options.prefix = "ops_".to_owned();
            options.effects =
                BTreeMap::from([("ro".to_owned(), External), ("bare".to_owned(), Read)]);
        });
        let kept: Vec<_> = effects(&pinned.expect("listed"))
            .into_iter()
            .filter(|(name, ..)| name == "ops_ro" || name == "ops_bare")
            .collect();
        assert_eq!(kept, [row("ops_ro", External, false), row("ops_bare", Read, false)]);
    }
    let unknown = listed(|options| options.effects = BTreeMap::from([("nope".to_owned(), Read)]));
    let error = unknown.err().expect("refused");
    assert_eq!(error.code(), "config_invalid");
    assert!(error.message().contains("nope"));

    // lugos sets no approval policy: needs_approval is yours, by the server's names or by its
    // declarations.
    let approval_saw: Arc<Mutex<Vec<McpToolInfo>>> = Arc::default();
    let seen = approval_saw.clone();
    let gate: ApprovalFn<()> = Arc::new(move |info: &McpToolInfo| {
        seen.lock().expect("unpoisoned").push(info.clone());
        let gated =
            info.name != "ro" && info.annotations.get("destructiveHint") != Some(&json!(false));
        let decision: NeedsApproval<()> = Arc::new(move |_: &Value, _: &ToolContext| gated);
        decision
    });
    let gated = listed(|options| {
        options.prefix = "ops_".to_owned();
        options.needs_approval = Some(gate);
    })
    .expect("listed");
    assert_eq!(*approval_saw.lock().expect("unpoisoned"), declared());
    let decisions: Vec<(String, bool)> =
        gated.tools.iter().map(|tool| (tool.spec().name, needs(tool))).collect();
    let expected: Vec<(String, bool)> =
        NAMES.iter().map(|name| (format!("ops_{name}"), !matches!(*name, "ro" | "open"))).collect();
    assert_eq!(decisions, expected);
    assert!(listed(|_| {}).expect("listed").tools.iter().all(|tool| !needs(tool)));

    // include keeps the tools you want; it sees every listed tool, without the prefix.
    let include_saw = Arc::default();
    let kept = listed(|options| {
        options.prefix = "ops_".to_owned();
        options.include = Some(recording(&include_saw, |info| info.name != "bare"));
    })
    .expect("listed");
    assert_eq!(*include_saw.lock().expect("unpoisoned"), declared());
    let names: Vec<String> = kept.tools.iter().map(|tool| tool.spec().name).collect();
    let expected: Vec<String> =
        NAMES.iter().filter(|name| **name != "bare").map(|name| format!("ops_{name}")).collect();
    assert_eq!(names, expected);
    // An effects key names a listed tool, even one that include drops: it is accepted.
    let dropped = listed(|options| {
        options.include = Some(Arc::new(|info: &McpToolInfo| info.name != "bare"));
        options.effects = BTreeMap::from([("bare".to_owned(), Read)]);
    })
    .expect("listed");
    assert!(dropped.tools.iter().all(|tool| tool.spec().name != "bare"));
}

/// given the McpToolInfo type, when an option reads it, then the name is a string and the annotations are always present, possibly empty
#[test]
fn the_mcp_tool_info_type() {
    let mut info = McpToolInfo::default();
    info.name = "wipe".to_owned();
    let name: &String = &info.name;
    assert_eq!(
        (name.as_str(), info.title.as_deref(), info.description.as_deref()),
        ("wipe", None, None)
    );
    let annotations: &Map<String, Value> = &info.annotations;
    assert!(annotations.is_empty());
    assert_eq!(annotations.get("destructiveHint"), None);
    // A server's tool without annotations gives an empty map too.
    let saw: Arc<Mutex<Vec<McpToolInfo>>> = Arc::default();
    let include = recording(&saw, |_| true);
    let connection = listed(|options| options.include = Some(include)).expect("listed");
    assert_eq!(connection.tools.len(), NAMES.len());
    let bare = saw.lock().expect("unpoisoned").last().cloned().expect("the bare tool");
    assert_eq!((bare.name.as_str(), bare.annotations.len()), ("bare", 0));
}
