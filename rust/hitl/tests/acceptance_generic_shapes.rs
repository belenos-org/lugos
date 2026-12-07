// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! FR-PRT10 for Rust (ADR 0021, section 5): the managed shapes are generic over their state and
//! ask slots, with `SerializedRunState` and `Elicitation` as defaults, so a store whose slots hold
//! `serde_json::Value` passes `lugos-testing`'s opaque-field contract, holding envelope objects and
//! envelope text, while today's names and stores are unchanged (divergence D-16, closed in M18).

mod support;

use futures::executor::block_on;
use lugos_core::{ApprovalStore, Clock, Elicitation, RunStore, SerializedRunState};
use lugos_hitl::{
    ManagedApprovalStoreShape, ManagedRunStoreShape, MemoryApprovalStore, MemoryRunStore,
    managed_memory_approval_store, managed_memory_run_store,
};
use lugos_testing::{OpaqueStores, fixed_clock, opaque_field_contract};
use serde_json::Value;
use std::sync::Arc;
use support::bridge::Bridge;

fn clock() -> Arc<dyn Clock> {
    Arc::new(fixed_clock(0, 0))
}

/// FR-PRT10: given the managed store shapes generic over their state and ask slots, today's names
/// unchanged, and opaque_field_contract, when the contract runs on the memory stores holding
/// envelope objects and envelope text, then it passes, and the stores with the default slots are
/// still managed stores and core stores
#[test]
fn generic_shapes_keep_envelopes_and_todays_names() {
    let cases = opaque_field_contract(
        OpaqueStores::default()
            .runs(|| Bridge(MemoryRunStore::<Value>::managed(clock())))
            .approvals(|| Bridge(MemoryApprovalStore::<Value, Value>::managed(clock()))),
    );
    let names: Vec<&str> = cases.iter().map(|case| case.name.as_str()).collect();
    assert_eq!(names.len(), 2, "{names:?}");
    for case in &cases {
        assert_eq!(block_on(case.run()), Ok(()), "{}", case.name);
    }

    let runs = managed_memory_run_store(clock());
    let approvals = managed_memory_approval_store(clock());
    let _: &dyn ManagedRunStoreShape = &runs;
    let _: &dyn ManagedRunStoreShape<SerializedRunState> = &runs;
    let _: &dyn RunStore = &runs;
    let _: &dyn ManagedApprovalStoreShape = &approvals;
    let _: &dyn ManagedApprovalStoreShape<SerializedRunState, Elicitation> = &approvals;
    let _: &dyn ApprovalStore = &approvals;
}
