// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/hitl/test/acceptance/durable-config.test.ts
//!
//! A desk's `runs` configuration (ADR 0008, section 3): FR-LS5. A `u64` lease length rules out
//! the reference's negative, fractional and NaN lengths, and the type requires `ids`; a Rust crate
//! has no global object to add keys to, and this one starts no timer and makes no network call.

mod support;

use lugos_hitl::{
    DeskOptions, DurableRuns, create_approvals, memory_approval_store, memory_run_store,
};
use lugos_testing::{fixed_clock, sequential_ids};
use std::sync::Arc;

/// FR-LS5: given createApprovals with runs whose leaseMs is 0, −1, 1.5 or NaN, or without ids; a fresh module scope, when the desks are created; @lugos/hitl is imported and memoryRunStore(), createApprovals({ store, clock, runs }) and durableRun() are called, then each invalid desk throws LugosConfigError. The import and calls add no globalThis key, start no timer and call no fetch
#[test]
fn the_runs_configuration() {
    let options = |lease_ms| {
        let mut options =
            DeskOptions::new(Arc::new(memory_approval_store()), Arc::new(fixed_clock(0, 0)));
        let ids = Arc::new(sequential_ids("lease-"));
        options.runs = Some(DurableRuns { store: Arc::new(memory_run_store()), ids, lease_ms });
        options
    };
    let error = create_approvals(options(0)).err().expect("refused");
    assert_eq!(error.code, lugos_core::ErrorCode::ConfigInvalid, "{error}");
    let desk = create_approvals(options(1_000)).expect("a valid desk");
    assert!(desk.durable_run().expect("a desk with runs").journal().is_empty());
    let plain = create_approvals(DeskOptions::new(
        Arc::new(memory_approval_store()),
        Arc::new(fixed_clock(0, 0)),
    ));
    let error = plain.expect("a valid desk").durable_run().err().expect("no runs");
    assert_eq!(error.code, lugos_core::ErrorCode::ConfigInvalid, "{error}");
}
