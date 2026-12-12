// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/ag-ui/test/usage/record-approval-requests.test.ts
//!
//! Task: record the requests of an interrupted run before the page shows them. Your store writes
//! each request and says when it expires; a request that nobody recorded is never shown.

mod support;

use futures::FutureExt;
use lugos_ag_ui::{
    ActivitiesFn, AguiActivity, AguiHandlerOptions, InterruptsFn, RecordedInterrupts, agui_handler,
};
use lugos_core::{Agent, AgentEvent, Budget, Decision, Middleware};
use serde_json::{Map, json};
use std::sync::Arc;
use support::{
    Heard, Tasks, agent_options, client_run, count, done, publish, push, reply, requests_of,
    run_body, scripted_with, seen, start, tool,
};

/// A run whose reply calls both tools: publish needs approval, and before_tool asks about lookup.
fn editor() -> Agent {
    let calls = [("call-publish", "publish", "{}"), ("call-lookup", "lookup", "{}")];
    let mut hooks = Middleware::default();
    hooks.before_tool = Some(Arc::new(|_, call| {
        let reason = "May I read the draft?".to_owned();
        let asks = call.name == "lookup";
        done(if asks { Decision::Interrupt { reason } } else { Decision::Proceed })
    }));
    let mut options = agent_options(vec![publish(), tool("lookup", json!({ "words": 120 }))]);
    options.instructions = Some("SECRET instructions".to_owned());
    options.middleware = vec![hooks];
    scripted_with(vec![reply(&[], &calls)], Budget::new(4), options).0
}

/// One approval card per request, shown in the page before the run ends.
fn approval_card() -> ActivitiesFn {
    Arc::new(|event| {
        let AgentEvent::Interrupt { request, .. } = event else { return None };
        let tool = request.call.as_ref().map(|call| &call.name);
        Some(AguiActivity {
            message_id: format!("approval-{}", request.request_id),
            activity_type: "approval-card".to_owned(),
            content: Map::from_iter([
                ("requestId".to_owned(), json!(request.request_id)),
                ("tool".to_owned(), json!(tool)),
            ]),
            replace: None,
        })
    })
}

/// given a run that interrupts on two tool calls, when it is served with an interrupts hook, then
/// the hook gets both requests and the request context, and RUN_FINISHED lists one interrupt per
/// request with its recorded expiry and effect, after the approval cards
#[test]
fn each_request_is_recorded_then_shown() {
    let (tasks, stored) = (Tasks::default(), Heard::default());
    let mut options = AguiHandlerOptions::new(editor(), start, tasks.spawn());
    options.activities = Some(approval_card());
    let storing = stored.clone();
    let interrupts: InterruptsFn = Arc::new(move |events, ctx| {
        // Your store writes each request and returns when it expires, by request id.
        let requests = requests_of(&events).into_iter().enumerate();
        let recorded: RecordedInterrupts = requests
            .map(|(index, each)| (each.request_id, format!("2200-01-0{}T00:00:00.000Z", index + 1)))
            .collect();
        push(&storing, (events, ctx));
        done(recorded)
    });
    options.interrupts = Some(interrupts);

    let client = client_run(&tasks, &agui_handler(options), &run_body("run-1"));

    let [(events, ctx)] = &seen(&stored)[..] else { panic!("the hook was not called once") };
    assert_eq!((&*ctx.body.thread_id, &*ctx.body.run_id), ("t1", "run-1"));
    // before_tool is asked before needs_approval, so the lookup's request comes first.
    let requests = requests_of(events);
    let [asked, approval] = &requests[..] else { panic!("not two requests") };
    let interrupts = json!([
        {
            "id": asked.request_id, // the interruptId the client answers with
            "reason": "tool_approval",
            "message": "May I read the draft?",
            "toolCallId": "call-lookup",
            "expiresAt": "2200-01-01T00:00:00.000Z",
            "metadata": { "lugos": { "effect": "read" } },
        },
        {
            "id": approval.request_id,
            "reason": "tool_approval",
            "message": approval.reason,
            "toolCallId": "call-publish",
            "expiresAt": "2200-01-02T00:00:00.000Z",
            "metadata": { "lugos": { "effect": "write" } },
        },
    ]);
    let last = client.last();
    assert_eq!(last["outcome"], json!({ "type": "interrupt", "interrupts": interrupts }));
    assert_eq!(last["metadata"], json!({ "lugos": { "stopReason": "interrupted" } }));
    let cards = [(asked, "lookup"), (approval, "publish")].map(|(request, tool)| {
        json!({
            "type": "ACTIVITY_SNAPSHOT",
            "messageId": format!("approval-{}", request.request_id),
            "activityType": "approval-card",
            "content": { "requestId": request.request_id, "tool": tool },
        })
    });
    let at = client.events.len();
    assert_eq!(client.events[at - 3..at - 1], cards);
    // The run state the hook received never reaches the client.
    assert!(!client.text.contains("SECRET"));
}

/// FR-AG5: given a run that interrupts with an approval card per request, served with an interrupts
/// hook that fails and then with no interrupts hook at all, when the run interrupts, then the
/// stream ends with RUN_ERROR interrupt_not_recorded and shows neither an interrupt nor an approval
/// card
#[test]
fn fr_ag5_an_unrecorded_request_is_never_shown() {
    let failing: InterruptsFn =
        Arc::new(|_, _| async { Err("the approval store is down".into()) }.boxed());
    for interrupts in [Some(failing), None] {
        let tasks = Tasks::default();
        let mut options = AguiHandlerOptions::new(editor(), start, tasks.spawn());
        options.activities = Some(approval_card());
        options.interrupts = interrupts;

        let client = client_run(&tasks, &agui_handler(options), &run_body("run-1"));

        // An interrupt that nobody can answer must not look resumable.
        assert_eq!(client.last()["type"], "RUN_ERROR");
        assert_eq!(client.last()["message"], "The run failed (interrupt_not_recorded).");
        assert_eq!(client.last()["code"], "interrupt_not_recorded");
        assert_eq!(count(&client.events, "ACTIVITY_SNAPSHOT"), 0);
        assert_eq!(count(&client.events, "RUN_FINISHED"), 0);
    }
}
