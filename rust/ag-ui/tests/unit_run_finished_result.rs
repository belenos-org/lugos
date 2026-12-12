// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/ag-ui/test/unit/run-finished-result.test.ts
//!
//! `RUN_FINISHED`'s `result` (ADR 0026, section 8): AG-UI's schema forbids `null` there, so a run
//! whose output is `null` finishes without `result`, as one whose output is absent does.

mod support;

use lugos_core::{AgentEvent, StopReason};
use serde_json::{Value, json};
use support::{mapped, schema, types_of};

/// FR-PMD19: given runs ending with output null, with no output and with output "Done.", when
/// aguiEvents maps each, then every RUN_FINISHED passes the AG-UI schema, null and absent give no
/// result, and the value gives result "Done."
#[test]
fn fr_pmd19_a_null_output_gives_no_result() {
    let cases =
        [(Some(Value::Null), None), (None, None), (Some(json!("Done.")), Some(json!("Done.")))];
    for (output, expected) in cases {
        let events = [
            AgentEvent::RunStarted {
                run_id: "lugos-1".to_owned(),
                agent: "a".to_owned(),
                model: None,
            },
            AgentEvent::RunFinished { stop_reason: StopReason::End, output: output.clone() },
        ];
        let mapped = mapped(&events);
        assert_eq!(types_of(&mapped), ["RUN_STARTED", "RUN_FINISHED"]);
        let finished = &mapped[1];
        assert!(schema::is_event(finished), "{output:?}");
        assert_eq!(finished.get("result"), expected.as_ref(), "{output:?}");
        assert_eq!((&finished["threadId"], &finished["runId"]), (&json!("t1"), &json!("r1")));
    }
}
