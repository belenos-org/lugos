// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! `conformance/fixtures/media/context.json`, replayed (FR-PMD10; ADR 0026 §5): redaction keeps
//! media parts and redacts the texts of tool content as tool results; compaction passes the head
//! with its media parts to `summarize`, and its trigger's `request_bytes` counts each media part
//! as `media_tokens` (default `MEDIA_TOKENS`), a URL part's own bytes included, as the reference's.

mod support;

use futures::future::{self, BoxFuture};
use futures::{FutureExt, StreamExt};
use lugos_context::{
    CompactionMemo, CompactionOptions, RedactWhere, Summary, TriggerView, compaction,
    redact_messages,
};
use lugos_core::{
    BoxError, Effect, Message, RunInput, RunOptions, StopReason, Tool, ToolContext, ToolOutput,
    ToolSpec, tool_content,
};
use lugos_testing::{canonical, fake_model};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use support::{Settings, agent};

fn fixture() -> Value {
    let path =
        format!("{}/../../conformance/fixtures/media/context.json", env!("CARGO_MANIFEST_DIR"));
    serde_json::from_str(&std::fs::read_to_string(path).expect("the fixture")).expect("JSON")
}

fn as_json(value: &impl serde::Serialize) -> Value {
    serde_json::to_value(value).expect("JSON")
}

/// A stub tool of a media run: each call id gives a value or tool content.
struct Calls {
    spec: ToolSpec,
    effect: Effect,
    calls: Value,
}

impl Tool for Calls {
    fn spec(&self) -> ToolSpec {
        self.spec.clone()
    }

    fn effect(&self) -> Effect {
        self.effect
    }

    fn execute(
        &self,
        _: Value,
        ctx: ToolContext,
    ) -> BoxFuture<'static, Result<ToolOutput, BoxError>> {
        let call = &self.calls[&ctx.call_id];
        let output = match call.get("content") {
            Some(content) => {
                let parts = serde_json::from_value(content.clone()).expect("parts");
                tool_content(parts, call["output"].clone())
            }
            None => ToolOutput::from(call["value"].clone()),
        };
        future::ready(Ok(output)).boxed()
    }
}

/// What a compaction case recorded: each trigger view and each head.
#[derive(Default)]
struct Seen {
    triggers: Vec<Value>,
    heads: Vec<Value>,
}

fn compacted(case: &Value) -> (Value, Seen) {
    let setup = &case["run"];
    let seen = Arc::new(Mutex::new(Seen::default()));
    let (on_trigger, on_head) = (seen.clone(), seen.clone());
    let trigger = move |view: &TriggerView<'_>| {
        let view = json!({ "messages": view.messages, "requestBytes": view.request_bytes });
        on_trigger.lock().expect("unpoisoned").triggers.push(view);
        true
    };
    let summarize = move |head: Vec<Message>, _ctx| {
        let mut seen = on_head.lock().expect("unpoisoned");
        seen.heads.push(as_json(&head));
        future::ready(Ok(Summary::new(format!("summary {}", seen.heads.len())))).boxed()
    };
    let memo: Arc<dyn CompactionMemo> = Arc::new(Mutex::new(HashMap::<String, String>::new()));
    let steps = |key: &str| case[key].as_u64().expect("a count");
    let mut options =
        CompactionOptions::new(trigger, summarize, steps("keepSteps"), steps("chunkSteps"), memo);
    options.media_tokens = case["mediaTokens"].as_u64();
    let tools = setup["agent"]["tools"].as_array().expect("tools").iter().map(|tool| {
        let spec = json!({
            "name": tool["name"], "description": tool["description"],
            "inputSchema": tool["inputSchema"],
        });
        let effect = serde_json::from_value(tool["effect"].clone()).expect("an effect");
        let spec = serde_json::from_value(spec).expect("a spec");
        Arc::new(Calls { spec, effect, calls: tool["calls"].clone() }) as Arc<dyn Tool>
    });
    let turns = serde_json::from_value(setup["model"]["turns"].clone()).expect("turns");
    let model = Arc::new(fake_model(turns));
    let settings = Settings {
        name: setup["agent"]["name"].as_str().expect("a name").to_owned(),
        instructions: setup["agent"]["instructions"].as_str().map(str::to_owned),
        middleware: vec![compaction(options).expect("valid options")],
        max_steps: setup["agent"]["budget"]["maxSteps"].as_u64().expect("maxSteps"),
        ..Settings::default()
    };
    let agent = agent(model.clone(), tools.collect(), settings);
    let input: RunInput = serde_json::from_value(setup["input"].clone()).expect("a run input");
    let mut handle = agent.run(input, RunOptions::default()).expect("the run starts");
    futures::executor::block_on(handle.by_ref().collect::<Vec<_>>());
    let result = futures::executor::block_on(handle.result());
    assert_eq!(result.stop_reason, Some(StopReason::End));
    let requests = model.requests();
    let recorded = json!({
        "tools": requests.first().map(|request| as_json(&request.tools)),
        "requests": requests.iter().map(|request| as_json(&request.messages)).collect::<Vec<_>>(),
    });
    let seen = std::mem::take(&mut *seen.lock().expect("unpoisoned"));
    (recorded, seen)
}

/// FR-PMD10: given media/context.json's messages with text and media parts and a compaction
/// whose head holds an image, when redact_messages and compaction run, then the text is
/// redacted and the media parts equal the input; summarize receives the head with its image; the
/// trigger's request bytes equal request_byte_length with the option's value (default
/// MEDIA_TOKENS), a URL part's own bytes counted
#[test]
fn redaction_and_compaction_with_media_equal_the_references() {
    let fixture = fixture();
    let redaction = &fixture["redaction"];
    let messages: Vec<Message> =
        serde_json::from_value(redaction["messages"].clone()).expect("messages");
    let (find, replace) = (redaction["find"].as_str(), redaction["replace"].as_str());
    let (find, replace) = (find.expect("find"), replace.expect("replace"));
    let seen = Mutex::new(Vec::new());
    let redacted = redact_messages(&messages, &|text: &str, place: RedactWhere| {
        seen.lock().expect("unpoisoned").push(json!([text, place.as_str()]));
        text.replace(find, replace)
    });
    assert_eq!(as_json(&redacted), redaction["redacted"]);
    assert_eq!(Value::Array(seen.into_inner().expect("unpoisoned")), redaction["seen"]);

    for case in fixture["compaction"]["cases"].as_array().expect("cases") {
        let name = case["name"].as_str().expect("a name");
        let (recorded, seen) = compacted(case);
        assert_eq!(recorded["tools"], case["tools"], "{name}: the tools");
        assert_eq!(canonical(&Value::Array(seen.triggers)), canonical(&case["triggers"]), "{name}");
        assert_eq!(Value::Array(seen.heads), case["heads"], "{name}: the heads");
        assert_eq!(recorded["requests"], case["requests"], "{name}: the requests");
    }
}
