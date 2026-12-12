// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! Task: serve an agent behind a wrapper of your own. Implement `RunnableAgent` over it: the
//! handler asks for a run's events and for what is left to drive once they ended.

mod support;

use futures::StreamExt;
use lugos_ag_ui::{AguiHandlerOptions, AguiRun, RunnableAgent, agui_handler};
use lugos_core::{Agent, Approvals, LugosError, RunOptions, SerializedRunState};
use serde_json::json;
use support::{Seen, Tasks, client_run, push, reply, run_body, scripted, seen, start, types_of};

/// An agent that counts the events of its runs.
struct Counted {
    agent: Agent,
    events: Seen<String>,
}

impl Counted {
    fn counting(&self, run: AguiRun) -> AguiRun {
        let seen = self.events.clone();
        let events = run.events.inspect(move |event| {
            push(&seen, json!(event)["type"].as_str().unwrap_or_default().to_owned());
        });
        AguiRun { events: events.boxed(), ..run }
    }
}

impl RunnableAgent<()> for Counted {
    fn name(&self) -> &str {
        self.agent.name()
    }

    fn run(&self, input: String, options: RunOptions) -> Result<AguiRun, LugosError> {
        self.agent.run(input, options).map(|run| self.counting(run.into()))
    }

    fn resume(
        &self,
        state: &SerializedRunState,
        approvals: Approvals,
        options: RunOptions,
    ) -> Result<AguiRun, LugosError> {
        self.agent.resume(state, approvals, options).map(|run| self.counting(run.into()))
    }
}

/// Given an agent behind a wrapper, when a client posts a question, then the wrapper sees every
/// event and the client reads the same run
#[test]
fn a_wrapper_sees_the_run_the_client_reads() {
    let (tasks, events) = (Tasks::default(), Seen::default());
    let agent = scripted(vec![reply(&["Hi."], &[])], Vec::new()).0;
    let counted = Counted { agent, events: events.clone() };
    let handle = agui_handler(AguiHandlerOptions::new(counted, start, tasks.spawn()));

    let client = client_run(&tasks, &handle, &run_body("run-1"));

    assert_eq!(client.last()["result"], "Hi.");
    assert_eq!(types_of(&client.events)[0], "RUN_STARTED");
    let expected = ["run.started", "step.started", "text.delta", "usage", "run.finished"];
    assert_eq!(seen(&events), expected);
}
