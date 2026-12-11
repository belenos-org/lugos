// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/governance/test/acceptance/media-encrypted.test.ts
//!
//! Sealed stores with media (ADR 0025 §4, §5 and §7): `encrypted` seals a conversation input of
//! parts and a journal entry's tool content whole, and opens them to the same parts; a text
//! exchange is sealed as before. Ports `packages/governance/test/acceptance/media-encrypted.test.ts`
//! (M20).

mod support;

use futures::FutureExt;
use futures::executor::block_on;
use futures::future::{self, BoxFuture};
use lugos_core::{
    AgentEvent, BoxError, Conversation, ConversationExchange, Effect, RunInput, RunOptions,
    SettledOutcome, Tool, ToolContext, ToolOutput, ToolSpec, UserPart, tool_content,
};
use lugos_governance::{
    EncryptOptions, ManagedConversationStoreShape, audited_agent, encrypted, scoped,
};
use lugos_hitl::{
    DeskOptions, DurableRuns, ManagedApprovalStoreShape, ManagedRunStoreShape, MemoryApprovalStore,
    MemoryRunStore, ScopeShape, create_approvals,
};
use lugos_testing::sequential_ids;
use serde_json::{Value, json};
use std::sync::Arc;
use support::keys::Ring;
use support::{
    LEASE_MS, MovableClock, call_turn, collect, conversations, keeping, scripted, text_turn,
};

const PNG_DATA: &str = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
const PDF_DATA: &str = "JVBERi0xLjQK";
const SIGNED: &str = "https://images.example.test/scan.webp?sig=SIGNED-SECRET";
const FORBIDDEN: [&str; 5] = [PNG_DATA, PDF_DATA, SIGNED, "SIGNED-SECRET", "Page 1 of the order"];

fn input() -> Vec<UserPart> {
    serde_json::from_value(json!([
        { "type": "text", "text": "Read this scan." },
        { "type": "image", "mediaType": "image/webp", "url": SIGNED },
        { "type": "file", "mediaType": "application/pdf", "filename": "order.pdf", "data": PDF_DATA },
    ]))
    .expect("parts")
}

fn content() -> Vec<UserPart> {
    serde_json::from_value(json!([
        { "type": "text", "text": "Page 1 of the order." },
        { "type": "image", "mediaType": "image/png", "data": PNG_DATA },
    ]))
    .expect("parts")
}

/// An external tool call is journaled, its outcome with it.
struct Scan;

impl Tool for Scan {
    fn spec(&self) -> ToolSpec {
        let schema = json!({ "type": "object" });
        ToolSpec {
            name: "scan".to_owned(),
            description: "Scans an order.".to_owned(),
            input_schema: schema.as_object().cloned().unwrap_or_default(),
        }
    }

    fn effect(&self) -> Effect {
        Effect::External
    }

    fn execute(
        &self,
        _: Value,
        _: ToolContext,
    ) -> BoxFuture<'static, Result<ToolOutput, BoxError>> {
        future::ready(Ok(tool_content(content(), json!({ "pages": 1 })))).boxed()
    }
}

/// FR-MED10: given encrypted stores and a durable run, audited, whose input holds an image URL
/// and a PDF and whose tool returns tool content, when the run ends and the stores are read, then
/// the sealed conversation and journal hold no payload in clear and open to the same parts, and a
/// text exchange is sealed and opened as before
#[test]
fn sealed_stores_keep_media_sealed_and_open_them_whole() {
    let keys = Ring::one();
    let clock = MovableClock::new(1_000);
    let none = ScopeShape::default();
    let inner_runs = Arc::new(MemoryRunStore::<Value>::managed(clock.clone()));
    let inner_approvals = Arc::new(MemoryApprovalStore::<Value, Value>::managed(clock.clone()));
    let inner_talks = conversations(clock.clone());
    let runs = Arc::new(scoped(
        Arc::new(encrypted(
            inner_runs.clone() as Arc<dyn ManagedRunStoreShape<Value>>,
            EncryptOptions::new(keys.clone()),
        )) as Arc<dyn ManagedRunStoreShape>,
        none.clone(),
    ));
    let approvals = Arc::new(scoped(
        Arc::new(encrypted(
            inner_approvals as Arc<dyn ManagedApprovalStoreShape<Value, Value>>,
            EncryptOptions::new(keys.clone()),
        )) as Arc<dyn ManagedApprovalStoreShape>,
        none.clone(),
    ));
    let talks = encrypted(
        inner_talks.clone() as Arc<dyn ManagedConversationStoreShape>,
        EncryptOptions::new(keys.clone()),
    );
    let talks = Arc::new(talks);
    let mut options = DeskOptions::new(approvals, clock.clone());
    options.runs = Some(DurableRuns {
        store: runs.clone(),
        ids: Arc::new(sequential_ids("lease-")),
        lease_ms: LEASE_MS,
    });
    let desk = create_approvals(options).expect("a desk");
    let turns = vec![call_turn(&["scan"], "{}"), text_turn("Order 7 is paid.")];
    let (audit, entries) = keeping(clock.clone());
    let agent =
        audited_agent(scripted(vec![Arc::new(Scan)], turns, clock.clone(), "m-", vec![]), audit);
    let mut run = RunOptions::default();
    run.durable = Some(desk.durable_run().expect("durable"));
    let store =
        Arc::new(scoped(talks.clone() as Arc<dyn ManagedConversationStoreShape>, none.clone()));
    run.conversation = Some(Conversation::new(store, Some("conv-1".to_owned())));
    let events = collect(agent.run(RunInput::from(input()), run).expect("the run starts"));
    assert!(matches!(events.last(), Some(AgentEvent::RunFinished { .. })), "{events:?}");
    let run_id = match &events[0] {
        AgentEvent::RunStarted { run_id, .. } => run_id.clone(),
        _ => String::new(),
    };

    let stored = block_on(async {
        let run = ManagedRunStoreShape::<Value>::load(&*inner_runs, &run_id, &none).await;
        let exchanges =
            ManagedConversationStoreShape::load(&*inner_talks, "conv-1", 5, &none).await;
        json!({
            "run": serde_json::to_value(run.expect("loaded")).expect("JSON"),
            "exchanges": serde_json::to_value(exchanges.expect("read")).expect("JSON"),
        })
    });
    let text = stored.to_string();
    for forbidden in FORBIDDEN {
        assert!(!text.contains(forbidden), "{forbidden}");
    }
    let audited = serde_json::to_string(&*entries.lock().expect("unpoisoned")).expect("JSON");
    assert!(!audited.contains(PDF_DATA));

    let opened = block_on(ManagedConversationStoreShape::load(&*talks, "conv-1", 5, &none));
    let expected = ConversationExchange {
        run_id: run_id.clone(),
        input: RunInput::from(input()),
        output: json!("Order 7 is paid."),
    };
    assert_eq!(opened.expect("opened"), vec![expected]);
    let record = block_on(lugos_core::RunStore::load(&*runs, &run_id));
    let journal = record.expect("loaded").expect("a record").journal;
    assert!(journal.iter().any(|entry| entry.outcome
        == Some(SettledOutcome::Attached {
            value: json!({ "pages": 1 }),
            content: content(),
            usage: None
        })));

    // A text exchange: its input sealed as the JSON text of one envelope, opened as the text.
    let exchange = ConversationExchange {
        run_id: "r2".to_owned(),
        input: "Is it paid?".into(),
        output: json!("Yes."),
    };
    block_on(ManagedConversationStoreShape::append(&*talks, "conv-2", exchange.clone(), &none))
        .expect("appended");
    let sealed = block_on(ManagedConversationStoreShape::load(&*inner_talks, "conv-2", 1, &none))
        .expect("read");
    let RunInput::Text(text) = &sealed[0].input else { panic!("a sealed text") };
    let envelope: Value = serde_json::from_str(text).expect("an envelope");
    assert_eq!((envelope["v"].clone(), envelope["kid"].is_string()), (json!(1), true));
    let opened = block_on(ManagedConversationStoreShape::load(&*talks, "conv-2", 1, &none));
    assert_eq!(opened.expect("opened"), vec![exchange]);
}
