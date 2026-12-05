// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/rag/test/usage/cite-only-retrieved-passages.test.ts
//!
//! Task: make the model cite only passages it actually retrieved in this run. Here the
//! application's citations are data: the `citations` of an `answer` tool call. The guard reads
//! them through `cited`, and guides the model when one was never retrieved.

mod support;

use futures::FutureExt;
use futures::executor::block_on;
use futures::future::{self, BoxFuture};
use lugos_core::{
    AgentEvent, ApprovalAnswer, Approvals, AssistantPart, BoxError, Decision, Effect,
    EmbeddingPort, Message, ModelStreamPart, RunOptions, Tool, ToolContext, ToolError,
    ToolErrorCode, ToolOutput, ToolSpec, VectorPort,
};
use lugos_rag::{
    ChunkOptions, GroundedCitationsOptions, IndexOptions, MandatoryFilter, RetrievalTool,
    RetrievalToolOptions, RetrieverOptions, SourceDocument, grounded_citations, index_documents,
    retrieval_tool, retriever,
};
use lugos_testing::{hash_embedder, memory_vector_port};
use serde_json::{Value, json};
use std::sync::{Arc, Mutex};
use support::{calls, events, filter, final_text, object, reader, stop_reason};

/// The ids in an `answer` input `{ citations: [...] }`; anything else cites nothing.
fn citations_of(input: &str) -> Vec<String> {
    let value: Value = serde_json::from_str(input).unwrap_or(Value::Null);
    let citations = value.get("citations").and_then(Value::as_array).cloned().unwrap_or_default();
    citations.iter().filter_map(|id| id.as_str().map(str::to_owned)).collect()
}

/// The application's accessor: the citations of the `answer` tool calls of a reply.
fn cited(reply: &Message) -> Vec<String> {
    let Message::Assistant { content } = reply else { return Vec::new() };
    content
        .iter()
        .flat_map(|part| match part {
            AssistantPart::ToolCall(call) if call.name == "answer" => citations_of(&call.input),
            _ => Vec::new(),
        })
        .collect()
}

fn search(call_id: &str) -> (&str, &'static str, Value) {
    (call_id, "search", json!({ "query": "tides moon" }))
}

fn answer<'a>(call_id: &'a str, citations: &[&str]) -> (&'a str, &'static str, Value) {
    (call_id, "answer", json!({ "text": "The Moon drives the tides.", "citations": citations }))
}

fn reply(parts: &[(&str, &str, Value)]) -> Vec<ModelStreamPart> {
    calls(parts)
}

fn done() -> Vec<ModelStreamPart> {
    final_text("Done.")
}

/// What the application observes of a run: the guidance sent back, the tool calls that ran and
/// the stop reason.
#[derive(Debug, PartialEq)]
struct Observed {
    guidance: Vec<String>,
    ran: Vec<String>,
    stop_reason: Vec<String>,
}

fn observe(all: &[AgentEvent]) -> Observed {
    let mut observed =
        Observed { guidance: Vec::new(), ran: Vec::new(), stop_reason: stop_reason(all) };
    for event in all {
        match event {
            AgentEvent::Decision { decision: Decision::Guide { feedback }, .. } => {
                observed.guidance.push(feedback.clone());
            }
            AgentEvent::ToolCall { call } => observed.ran.push(call.call_id.clone()),
            _ => {}
        }
    }
    observed
}

fn names(items: &[&str]) -> Vec<String> {
    items.iter().map(|item| (*item).to_owned()).collect()
}

/// Two articles, one published and one draft, and a search tool over published ones only.
fn published_search(options: RetrievalToolOptions) -> RetrievalTool {
    let embedder: Arc<dyn EmbeddingPort> = Arc::new(hash_embedder(64).expect("valid"));
    let vectors: Arc<dyn VectorPort> = Arc::new(memory_vector_port());
    let mut indexing = IndexOptions::new(
        embedder.clone(),
        vectors.clone(),
        ChunkOptions { size: 200, overlap: 20 },
    );
    for (id, text, status) in [
        ("tides", "# Tides\n\nTides follow the Moon.", "published"),
        ("storms", "# Storms\n\nA draft about storms.", "draft"),
    ] {
        let mut document = SourceDocument::new(id, text);
        document.metadata = object(json!({ "status": status }));
        indexing.documents.push(document);
    }
    block_on(index_documents(indexing)).expect("indexed");
    let published = MandatoryFilter::Fixed(filter(json!([{ "status": "published" }])));
    retrieval_tool(
        retriever(RetrieverOptions::new(embedder, vectors, published, 3)).expect("valid"),
        options,
    )
}

/// A tool of the application: its name, its result, and whether it needs approval.
struct Own {
    name: &'static str,
    output: Arc<dyn Fn(&Value) -> ToolOutput + Send + Sync>,
    shown: Arc<Mutex<Vec<String>>>,
}

impl Tool for Own {
    fn spec(&self) -> ToolSpec {
        support::from_json(
            json!({ "name": self.name, "description": "A tool of the application.", "inputSchema": { "type": "object" } }),
        )
    }

    fn effect(&self) -> Effect {
        Effect::Read
    }

    fn execute(
        &self,
        input: Value,
        ctx: ToolContext,
    ) -> BoxFuture<'static, Result<ToolOutput, BoxError>> {
        self.shown.lock().expect("unpoisoned").push(ctx.call_id.clone());
        future::ready(Ok((self.output)(&input))).boxed()
    }
}

/// The `answer` tool: it shows the answer to the user, recording its call id in `shown`.
fn answer_tool(shown: &Arc<Mutex<Vec<String>>>) -> Arc<dyn Tool> {
    Arc::new(Own {
        name: "answer",
        output: Arc::new(|_| ToolOutput::Value(json!("shown"))),
        shown: Arc::clone(shown),
    })
}

/// The retrieval tool as a result size cap would leave it: the passages hidden in a preview.
struct Truncated(RetrievalTool);

/// The retrieval tool behind an approval.
struct Reviewed(RetrievalTool);

impl Tool for Truncated {
    fn spec(&self) -> ToolSpec {
        self.0.spec()
    }

    fn effect(&self) -> Effect {
        self.0.effect()
    }

    fn execute(
        &self,
        input: Value,
        ctx: ToolContext,
    ) -> BoxFuture<'static, Result<ToolOutput, BoxError>> {
        let inner = self.0.execute(input, ctx);
        async move {
            let ToolOutput::Value(value) = inner.await? else { return Err("not a value".into()) };
            let text = value.to_string();
            let preview: String = text.chars().take(80).collect();
            Ok(ToolOutput::Value(
                json!({ "truncated": true, "originalBytes": text.len(), "preview": preview }),
            ))
        }
        .boxed()
    }
}

impl Tool for Reviewed {
    fn spec(&self) -> ToolSpec {
        self.0.spec()
    }

    fn effect(&self) -> Effect {
        self.0.effect()
    }

    fn needs_approval<'a>(
        &'a self,
        _: &'a Value,
        _: &'a ToolContext,
    ) -> BoxFuture<'a, Result<bool, BoxError>> {
        future::ready(Ok(true)).boxed()
    }

    fn execute(
        &self,
        input: Value,
        ctx: ToolContext,
    ) -> BoxFuture<'static, Result<ToolOutput, BoxError>> {
        self.0.execute(input, ctx)
    }
}

fn guard() -> lugos_core::Middleware {
    grounded_citations(GroundedCitationsOptions::new(cited))
}

fn run(turns: Vec<Vec<ModelStreamPart>>, tools: Vec<Arc<dyn Tool>>, max_steps: u64) -> Observed {
    let agent = reader(turns, tools, vec![guard()], max_steps);
    observe(&events(agent.run("What drives the tides?", RunOptions::default())))
}

/// FR-G1: given groundedCitations and replies citing a passage retrieved earlier, a guessed id,
/// one from the same reply or a truncated result, and a model always citing an unknown id, when
/// they run, then the first is not guided, the next three are guided naming the ids, and the last
/// ends with max_steps
#[test]
fn only_citations_of_earlier_results_pass() {
    let shown = Arc::default();
    let published =
        || -> Arc<dyn Tool> { Arc::new(published_search(RetrievalToolOptions::default())) };
    let tools = |search: Arc<dyn Tool>| vec![search, answer_tool(&shown)];

    // Search first, then cite what came back: nothing to say.
    let grounded = run(
        vec![reply(&[search("s1")]), reply(&[answer("a1", &["tides#0"])]), done()],
        tools(published()),
        6,
    );
    assert_eq!(
        grounded,
        Observed { guidance: Vec::new(), ran: names(&["s1", "a1"]), stop_reason: names(&["end"]) }
    );

    // A guessed id: the reply is discarded, its answer is not shown, and the model tries again.
    let guessed = run(
        vec![
            reply(&[search("s1")]),
            reply(&[answer("a1", &["storms#0", "tides#0"])]),
            reply(&[answer("a2", &["tides#0"])]),
            done(),
        ],
        tools(published()),
        6,
    );
    assert_eq!(guessed.guidance.len(), 1);
    assert!(guessed.guidance[0].contains("\"storms#0\"")); // the default guidance quotes each id
    assert!(!guessed.guidance[0].contains("tides#0"));
    assert_eq!(guessed.ran, names(&["s1", "a2"]));

    // A citation in the same reply as its search is not grounded yet.
    let same_reply = run(
        vec![
            reply(&[search("s1"), answer("a1", &["tides#0"])]),
            reply(&[search("s2")]),
            reply(&[answer("a2", &["tides#0"])]),
            done(),
        ],
        tools(published()),
        6,
    );
    assert_eq!(same_reply.guidance.len(), 1);
    assert!(same_reply.guidance[0].contains("tides#0"));
    assert_eq!(same_reply.ran, names(&["s2", "a2"]));

    // A truncated result hides its passages from the model, so it grounds nothing.
    let truncated = Arc::new(Truncated(published_search(RetrievalToolOptions::default())));
    let hidden = run(
        vec![reply(&[search("s1")]), reply(&[answer("a1", &["tides#0"])]), done()],
        tools(truncated),
        6,
    );
    assert_eq!(hidden.guidance.len(), 1);
    assert!(hidden.guidance[0].contains("tides#0"));
    assert_eq!(hidden.ran, names(&["s1"]));

    assert_eq!(*shown.lock().expect("unpoisoned"), names(&["a1", "a2", "a2"]));

    // A model that keeps citing an unretrieved id runs out of steps.
    let stubborn = run(
        vec![
            reply(&[answer("a1", &["storms#0"])]),
            reply(&[answer("a2", &["storms#0"])]),
            reply(&[answer("a3", &["storms#0"])]),
        ],
        tools(published()),
        3,
    );
    assert_eq!(stubborn.guidance.len(), 3);
    assert_eq!((stubborn.ran, stubborn.stop_reason), (Vec::new(), names(&["max_steps"])));
}

/// given a retrieval tool renamed lookup and the application's own feedback, when a reply cites
/// retrieved and unretrieved ids, some twice, then the feedback receives each unretrieved id once,
/// in citation order, and its text is sent to the model
#[test]
fn the_application_feedback_gets_each_ungrounded_id_once() {
    let mut naming = RetrievalToolOptions::default();
    naming.name = "lookup".to_owned();
    let lookup = Arc::new(published_search(naming));
    let mut options = GroundedCitationsOptions::new(cited);
    options.tool = "lookup".to_owned();
    options.feedback = Some(Arc::new(|ids: &[String]| {
        format!("Cite only passages from lookup. Not retrieved: {}", ids.join(" "))
    }));
    let agent = reader(
        vec![
            reply(&[("l1", "lookup", json!({ "query": "tides moon" }))]),
            reply(&[answer("a1", &["storms#1", "tides#0", "storms#0", "storms#1"])]),
            reply(&[answer("a2", &["tides#0"])]),
            done(),
        ],
        vec![lookup, answer_tool(&Arc::default())],
        vec![grounded_citations(options)],
        6,
    );

    assert_eq!(
        observe(&events(agent.run("What drives the tides?", RunOptions::default()))),
        Observed {
            guidance: names(&["Cite only passages from lookup. Not retrieved: storms#1 storms#0"]),
            ran: names(&["l1", "a2"]),
            stop_reason: names(&["end"]),
        }
    );
}

/// given a passage id that another tool returned in the citation shape, when a reply cites it,
/// then it is not grounded: only results of the retrieval tool ground a citation
#[test]
fn only_the_retrieval_tool_grounds_citations() {
    // A tool of the application whose result happens to have the citation shape.
    let notes = Arc::new(Own {
        name: "notes",
        output: Arc::new(|_| {
            ToolOutput::Value(json!({
                "abstain": false,
                "passages": [{ "id": "storms#0", "documentId": "storms", "content": "Draft.", "similarity": 1, "source": {} }],
            }))
        }),
        shown: Arc::default(),
    });
    let observed = run(
        vec![
            reply(&[("n1", "notes", json!({})), search("s1")]),
            reply(&[answer("a1", &["storms#0"])]),
            reply(&[answer("a2", &[])]),
            done(),
        ],
        vec![
            Arc::new(published_search(RetrievalToolOptions::default())),
            notes,
            answer_tool(&Arc::default()),
        ],
        6,
    );

    assert_eq!(observed.guidance.len(), 1);
    assert!(observed.guidance[0].contains("\"storms#0\""));
    assert_eq!(observed.ran, names(&["n1", "s1", "a2"]));
}

/// given a search that needs approval and a reviewer who edits its query, when the reply cites a
/// passage of the edited search, then the citation is grounded
#[test]
fn an_edited_search_grounds_its_passages() {
    let reviewed = Arc::new(Reviewed(published_search(RetrievalToolOptions::default())));
    let agent = reader(
        vec![
            reply(&[("s1", "search", json!({ "query": "storms" }))]),
            reply(&[answer("a1", &["tides#0"])]),
            done(),
        ],
        vec![reviewed, answer_tool(&Arc::default())],
        vec![guard()],
        6,
    );

    let paused = events(agent.run("What drives the tides?", RunOptions::default()));
    assert_eq!(stop_reason(&paused), ["interrupted"]);
    let state = paused
        .iter()
        .find_map(|event| match event {
            AgentEvent::Interrupt { state, .. } => Some((**state).clone()),
            _ => None,
        })
        .expect("an interrupted run carries its state");
    // The reviewer approves the search with another query: the model receives
    // { editedInput, output }, and the guard reads the passages of `output`.
    let approvals: Approvals = state
        .approvals
        .iter()
        .map(|request| {
            let answer = ApprovalAnswer::Approved {
                input: Some(json!({ "query": "tides moon" })),
                content: None,
            };
            (request.request_id.clone(), answer)
        })
        .collect();
    let resumed = observe(&events(agent.resume(&state, approvals, RunOptions::default())));

    // The search's tool.call event came before the pause; the answer is shown, not guided.
    assert_eq!(
        resumed,
        Observed { guidance: Vec::new(), ran: names(&["a1"]), stop_reason: names(&["end"]) }
    );
}

/// given one agent with the guard that serves two runs, when the second run cites a passage that
/// only the first run retrieved, then the second run is guided: only passages retrieved in this
/// run ground a citation
#[test]
fn only_passages_of_this_run_ground_a_citation() {
    let agent = reader(
        vec![
            // First run: search, then cite.
            reply(&[search("s1")]),
            reply(&[answer("a1", &["tides#0"])]),
            done(),
            // Second run: cite at once, then search and cite again.
            reply(&[answer("a2", &["tides#0"])]),
            reply(&[search("s2")]),
            reply(&[answer("a3", &["tides#0"])]),
            done(),
        ],
        vec![
            Arc::new(published_search(RetrievalToolOptions::default())),
            answer_tool(&Arc::default()),
        ],
        vec![guard()],
        6,
    );

    let first = observe(&events(agent.run("What drives the tides?", RunOptions::default())));
    let second = observe(&events(agent.run("And what drives them again?", RunOptions::default())));

    assert_eq!(
        first,
        Observed { guidance: Vec::new(), ran: names(&["s1", "a1"]), stop_reason: names(&["end"]) }
    );
    assert_eq!(second.guidance.len(), 1);
    assert!(second.guidance[0].contains("\"tides#0\""));
    assert_eq!(second.ran, names(&["s2", "a3"]));
}

/// given a search tool of the application whose results lack the citation shape { abstain,
/// passages: [{ id }] } or are errors, when a reply cites ids those results mention, then the
/// guard grounds none of them and guides the model
#[test]
fn results_without_the_citation_shape_ground_nothing() {
    let shown = json!({ "abstain": false, "passages": [{ "id": "a#0" }] });
    let outputs = [
        json!({ "truncated": true, "originalBytes": 900, "preview": shown.to_string() }),
        json!({ "passages": [{ "id": "b#0" }] }), // no abstain
        json!({ "abstain": false, "passages": "c#0" }),
        json!({ "abstain": false, "passages": [{ "id": 7 }, "d#0", null] }),
        json!({ "editedInput": "x", "output": null }),
        json!("Search again for e#0."),
    ];
    // The guard reads any tool named `search`, not only the retrieval tool.
    let own_search = Arc::new(Own {
        name: "search",
        output: Arc::new(move |input| {
            let n = input["n"].as_u64().and_then(|n| usize::try_from(n).ok()).unwrap_or(usize::MAX);
            outputs.get(n).cloned().map_or_else(
                || ToolOutput::Error(ToolError::new(ToolErrorCode::ToolFailed, "f#0 is gone")),
                ToolOutput::Value,
            )
        }),
        shown: Arc::default(),
    });
    let ids = ["a#0", "b#0", "c#0", "d#0", "e#0", "f#0"];
    let searches: Vec<(String, Value)> =
        (0..ids.len()).map(|n| (format!("s{n}"), json!({ "n": n }))).collect();
    let parts: Vec<(&str, &str, Value)> =
        searches.iter().map(|(id, input)| (id.as_str(), "search", input.clone())).collect();
    let observed = run(
        vec![reply(&parts), reply(&[answer("a1", &ids)]), reply(&[answer("a2", &[])]), done()],
        vec![own_search, answer_tool(&Arc::default())],
        6,
    );

    assert_eq!(observed.guidance.len(), 1);
    for id in ids {
        assert!(observed.guidance[0].contains(&json!(id).to_string()), "{id}");
    }
    let mut ran: Vec<String> = searches.into_iter().map(|(id, _)| id).collect();
    ran.push("a2".to_owned());
    assert_eq!(observed.ran, ran);
    assert_eq!(observed.stop_reason, ["end"]);
}
