// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/ag-ui/test/unit/entry-point.test.ts
//!
//! The crate's public functions, read from its API snapshot, which `scripts/check-api.ts` keeps
//! equal to `src/lib.rs`. Its types have no counterpart among the reference's run-time exports.
//! `agui_router` is here as well, since the crate also ports the router of `@lugos/elysia`.

/// exports aguiEvents and aguiHandler
#[test]
fn exports_agui_events_and_agui_handler() {
    let functions = include_str!("../src/lib.rs")
        .split("pub use ")
        .skip(1)
        .flat_map(|used| used.split(';').next().unwrap_or_default().split([',', '{', '}', ':']))
        .map(str::trim)
        .filter(|name| name.starts_with("agui_"));
    let mut functions: Vec<&str> = functions.collect();
    functions.sort_unstable();
    assert_eq!(functions, ["agui_events", "agui_handler", "agui_router"]);
    let _: lugos_ag_ui::Serve;
}
