// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/elysia/test/acceptance/release.test.ts
//!
//! A claim given up when the resumed run cannot start (ADR 0007, section 6).

mod support;

use lugos_testing::fake_model;
use std::sync::Arc;
use support::router::{Harness, Setup, approve, text_turn, tool_turn};

/// FR-RV4: given the plugin with approvals; a run interrupted for approval; a start that, when
/// resuming, first returns a per-run model with another id, then the agent's, when a resume is
/// sent, then the same resume again, then a third time after the run ended, then the first gets 500
/// and leaves the answers recorded and the run unclaimed; the second streams, the tool runs once,
/// and the run ends with success; the third gets 409, and the tool has run once
#[test]
fn a_run_that_cannot_start_gives_its_claim_back() {
    let h = Harness::new(Setup::default());
    h.next(tool_turn(&["publish"]));
    let answer = [approve(&h.new_run("r1").interrupts()[0])];

    let other = fake_model(text_turn(&["Published."])).with_id("other:model");
    h.queue.lock().expect("unpoisoned").push_back(Arc::new(other));
    assert_eq!(h.resume(&answer).status, 500);
    assert_eq!(
        (h.each("status"), h.each("answeredBy")),
        (vec!["approved".into()], vec!["editor".into()])
    );
    assert_eq!(h.claimed(), [false]);
    assert!(h.log.started().is_empty());

    h.next(text_turn(&["Published."]));
    assert!(h.resume(&answer).succeeded());
    assert_eq!(h.log.ran(), ["publish"]);

    assert_eq!(h.resume(&answer).status, 409);
    assert_eq!(h.log.ran(), ["publish"]);
}
