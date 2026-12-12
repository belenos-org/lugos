// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/elysia/test/acceptance/carry.test.ts
//!
//! A returned ask's `carry` is server state (ADR 0010, section 4). Every body the router sends,
//! its frames, its queue and its resumes, is read as text and searched for a canary that only the
//! carry holds, while the stored run state and the re-run tool show it is there.

mod support;

use futures::future::BoxFuture;
use lugos_core::{
    BoxError, Effect, HttpRequest, Tool, ToolContext, ToolElicitation, ToolOutput, ToolSpec,
};
use serde_json::{Map, Value, json};
use std::sync::Arc;
use support::router::{
    Answered, Harness, Marker, Setup, call_turn, content, form, raw, resolved, response_schema,
    resume_request, rule, run_request, text_turn,
};
use support::{Seen, done, push, seen};

/// A string that only the carry of each ask holds.
const CANARY: &str = "canary-3f9c1e7a-carry-must-stay-on-the-server";

/// An `external` tool that returns an ask with a form and a carry holding `CANARY`, and, run again
/// with the answer, records what it got and returns a value free of the canary.
struct AskingTool {
    name: &'static str,
    seen: Seen<Value>,
}

impl Tool<Marker> for AskingTool {
    fn spec(&self) -> ToolSpec {
        ToolSpec {
            name: self.name.to_owned(),
            description: format!("Asks the user, then runs {}.", self.name),
            input_schema: Map::from_iter([("type".to_owned(), json!("object"))]),
        }
    }

    fn effect(&self) -> Effect {
        Effect::External
    }

    fn execute(
        &self,
        _: Value,
        ctx: ToolContext<Marker>,
    ) -> BoxFuture<'static, Result<ToolOutput, BoxError>> {
        let name = self.name;
        done(match ctx.answer {
            None => {
                let question = json!({
                    "message": format!("Which book for {name}?"), "requestedSchema": form(),
                });
                let question = serde_json::from_value(question).expect("a question");
                let mut asked = ToolElicitation::new(question);
                asked.carry = Some(json!({ "requestState": CANARY, "round": 1 }));
                ToolOutput::Elicitation(asked)
            }
            Some(answer) => {
                push(&self.seen, json!({ "name": name, "answer": answer, "carry": ctx.carry }));
                json!({ "done": name }).into()
            }
        })
    }
}

/// The elicitation interrupt of ADR 0007 for the ask of `name`, recorded as `id`.
fn interrupt_of(name: &str, id: &str) -> Value {
    json!({
        "id": id,
        "reason": "elicitation",
        "message": format!("Which book for {name}?"),
        "toolCallId": format!("call-{name}"),
        "responseSchema": response_schema(),
        "expiresAt": "2200-01-02T00:00:00.000Z",
        "metadata": { "lugos": { "effect": "external", "requestedSchema": form() } },
    })
}

/// FR-MI5: given @lugos/ag-ui and @lugos/elysia served with a run interrupted by returned asks
/// whose carry holds a canary string, when the official client runs it and the Elysia plugin lists
/// the requests (GET /approvals) and answers them through a partial then a final resume, then no
/// AG-UI frame and no Elysia response body contains the canary, while the stored run state holds it
/// and the re-run tools receive it as ctx.carry; and each interrupt is the elicitation interrupt of
/// ADR 0007
#[test]
fn a_carry_never_reaches_the_client() {
    let reran = Seen::default();
    let tool = |name| Arc::new(AskingTool { name, seen: reran.clone() }) as Arc<dyn Tool<Marker>>;
    let extra = vec![tool("lookup"), tool("confirm")];
    let h = Harness::new(Setup { extra, ..Setup::default() });
    h.set_can_answer(rule(|_, _, _| true));
    let bodies = Seen::default();
    let send = |request: HttpRequest| -> Answered {
        let answered = h.send(request);
        push(&bodies, answered.text.clone());
        answered
    };
    let queue = || {
        let listed = send(raw("GET", "/approvals", Some("author"), &Value::Null));
        assert_eq!(listed.status, 200);
        let listed: Vec<Value> = serde_json::from_str(&listed.text).expect("a queue");
        let listed = listed.iter().map(|each| json!([each["toolName"], each["elicitation"]]));
        listed.collect::<Vec<Value>>()
    };
    let resume = |run_id: &str, id: &str| {
        let entry = resolved(id, json!({ "action": "accept", "content": content() }));
        send(resume_request("writer", Some("author"), run_id, &[entry]))
    };

    h.next(call_turn(&[("lookup", json!({})), ("confirm", json!({}))]));
    let first = send(run_request("author", "r1"));
    assert!(json!(h.store.to_json()).to_string().contains(CANARY));
    let (lookup, confirm) = (h.request_for("lookup"), h.request_for("confirm"));
    let both = [interrupt_of("lookup", &lookup), interrupt_of("confirm", &confirm)];
    assert_eq!(first.last()["outcome"], json!({ "type": "interrupt", "interrupts": both }));

    let question = |name: &str| {
        let message = format!("Which book for {name}?");
        json!([name, { "message": message, "requestedSchema": form() }])
    };
    assert_eq!(queue(), [question("lookup"), question("confirm")]);

    let partial = resume("r2", &lookup);
    let left = json!({ "type": "interrupt", "interrupts": [interrupt_of("confirm", &confirm)] });
    assert_eq!(partial.last()["outcome"], left);
    assert_eq!(queue(), [question("confirm")]);

    h.next(text_turn(&["Done."]));
    assert!(resume("r3", &confirm).succeeded());
    let carry = json!({ "requestState": CANARY, "round": 1 });
    let expected = ["lookup", "confirm"]
        .map(|name| json!({ "name": name, "answer": content(), "carry": carry }));
    assert_eq!(seen(&reran), expected);
    assert!(queue().is_empty());

    let bodies = seen(&bodies);
    assert_eq!(bodies.len(), 6);
    assert!(bodies.iter().all(|body| !body.contains(CANARY)));
}
