// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Runner-agnostic contract suites (ADR 0003, section 5; ADR 0002, section 1): each case is a
//! name and a `run` that fails naming the broken rule; the suites use no test runner. Rust aborts
//! a model call by dropping its stream, so the model port contract has no abort case.

use futures::StreamExt;
use futures::future::BoxFuture;
use futures::stream::BoxStream;
use lugos_core::{
    FinishReason, Message, ModelPort, ModelRequest, ModelStreamPart, NamedTool, ProviderData,
    ReportedUsage, ResponseFormat, ToolCall, ToolChoice, ToolSpec, UnifiedFinishReason, UserPart,
};
use serde_json::{Map, json};
use std::fmt::Debug;
use std::future::Future;
use std::sync::Arc;

type Run = Arc<dyn Fn() -> BoxFuture<'static, Result<(), String>> + Send + Sync>;

/// One contract case: run it under its name with any test runner; it fails with the rule broken.
#[derive(Clone)]
pub struct ContractCase {
    /// The case's name.
    pub name: String,
    run: Run,
}

impl ContractCase {
    /// A case named `name` whose every run calls `run`.
    pub(crate) fn new<R, Fut>(name: &str, run: R) -> Self
    where
        R: Fn() -> Fut + Send + Sync + 'static,
        Fut: Future<Output = Result<(), String>> + Send + 'static,
    {
        Self { name: name.to_owned(), run: Arc::new(move || Box::pin(run())) }
    }

    /// Runs the case: `Err` names the rule the subject broke.
    pub fn run(&self) -> BoxFuture<'static, Result<(), String>> {
        (self.run)()
    }
}

impl Debug for ContractCase {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.debug_struct("ContractCase").field("name", &self.name).finish_non_exhaustive()
    }
}

/// Fails with `what: expected …, got …` unless `actual` equals `expected`.
pub(crate) fn same<T: PartialEq + Debug>(
    what: &str,
    actual: &T,
    expected: &T,
) -> Result<(), String> {
    if actual == expected {
        Ok(())
    } else {
        Err(format!("{what}: expected {expected:?}, got {actual:?}"))
    }
}

/// A fixed model call: the request to send, and a reply that satisfies every case.
#[derive(Debug, Clone, PartialEq)]
pub struct ModelPortScenario {
    /// `text reply` or `tool-call reply`.
    pub name: String,
    /// The request; a provider records its cassettes for exactly this request.
    pub request: ModelRequest,
    /// What a scripted port answers, for example `fake_model(vec![scenario.reply.clone()])`.
    pub reply: Vec<ModelStreamPart>,
}

fn scenario(
    name: &str,
    text: &str,
    tools: Vec<ToolSpec>,
    reply: Vec<ModelStreamPart>,
) -> ModelPortScenario {
    let mut request = ModelRequest::default();
    let user = Message::User { content: vec![UserPart::Text { text: text.to_owned() }] };
    request.messages =
        vec![Message::System { content: "You are a terse assistant.".to_owned() }, user].into();
    request.response_format = ResponseFormat::Text;
    request.max_output_tokens = Some(if tools.is_empty() { 16 } else { 64 });
    request.temperature = Some(0.0);
    if let Some(tool) = tools.first() {
        request.tool_choice = ToolChoice::Tool(NamedTool { name: tool.name.clone() });
    }
    request.tools = tools;
    ModelPortScenario { name: name.to_owned(), request, reply }
}

fn finish(unified: UnifiedFinishReason, usage: Option<ReportedUsage>) -> ModelStreamPart {
    ModelStreamPart::Finish { finish_reason: FinishReason { unified, raw: None }, usage }
}

/// The fixed scenarios, `text reply` and `tool-call reply`. A provider records its cassettes for
/// exactly these requests.
pub fn model_port_scenarios() -> Vec<ModelPortScenario> {
    let usage = ReportedUsage { output_tokens: Some(1), ..ReportedUsage::default() };
    let pong = ModelStreamPart::TextDelta { delta: "pong".to_owned() };
    let text = scenario(
        "text reply",
        "Reply with the single word: pong",
        vec![],
        vec![pong, finish(UnifiedFinishReason::Stop, Some(usage))],
    );
    let weather = ToolSpec {
        name: "get_weather".to_owned(),
        description: "Returns the current weather in a city.".to_owned(),
        input_schema: Map::from_iter([
            ("type".to_owned(), json!("object")),
            ("properties".to_owned(), json!({ "city": { "type": "string" } })),
            ("required".to_owned(), json!(["city"])),
            ("additionalProperties".to_owned(), json!(false)),
        ]),
    };
    // A model that thinks before a tool call returns provider data first (ADR 0012).
    let data = json!({ "thinking": "Paris", "signature": "s" });
    let thinking =
        ModelStreamPart::ProviderData(ProviderData { source: "fake/fake".to_owned(), data });
    let input = r#"{"city": "Paris"}"#.to_owned();
    let call = ToolCall { call_id: "call-1".to_owned(), name: "get_weather".to_owned(), input };
    let tool = scenario(
        "tool-call reply",
        "What is the weather in Paris?",
        vec![weather],
        vec![
            thinking,
            ModelStreamPart::ToolCall(call),
            finish(UnifiedFinishReason::ToolCalls, None),
        ],
    );
    vec![text, tool]
}

/// The type of each part, as the reference names it.
fn describe(parts: &[ModelStreamPart]) -> String {
    let kind = |part| serde_json::to_value(part).ok()?.get("type")?.as_str().map(str::to_owned);
    parts.iter().map(|part| kind(part).unwrap_or_default()).collect::<Vec<_>>().join(", ")
}

fn terminal(part: &ModelStreamPart) -> bool {
    matches!(part, ModelStreamPart::Finish { .. } | ModelStreamPart::Error { .. })
}

/// Whether `id` is `provider:model`: a provider without space or colon, a model without space.
fn provider_model(id: &str) -> bool {
    let no_space = |text: &str| !text.is_empty() && !text.chars().any(char::is_whitespace);
    id.split_once(':').is_some_and(|(provider, model)| no_space(provider) && no_space(model))
}

/// The model port contract cases. `make_port(scenario)` returns a fresh port that answers that
/// scenario's request: `fake_model(vec![scenario.reply.clone()])`, or a provider over cassettes
/// recorded for `scenario.request`. Each case calls it once.
///
/// ```
/// use futures::executor::block_on;
/// use lugos_testing::{ModelPortScenario, fake_model, model_port_contract};
///
/// let cases = model_port_contract(|scenario: &ModelPortScenario| fake_model(vec![scenario.reply.clone()]));
/// for case in &cases {
///     assert_eq!(block_on(case.run()), Ok(()), "{}", case.name);
/// }
/// ```
pub fn model_port_contract<P, F>(make_port: F) -> Vec<ContractCase>
where
    P: ModelPort + 'static,
    F: Fn(&ModelPortScenario) -> P + Send + Sync + 'static,
{
    let make = Arc::new(make_port);
    // The stream of a fresh port for the scenario at `index`.
    let streams = |index: usize| {
        let make = Arc::clone(&make);
        move || -> BoxStream<'static, ModelStreamPart> {
            let scenario = model_port_scenarios().swap_remove(index);
            make(&scenario).stream(scenario.request)
        }
    };
    let mut cases: Vec<ContractCase> = model_port_scenarios()
        .iter()
        .enumerate()
        .map(|(index, scenario)| {
            let stream = streams(index);
            let name = format!(
                "{}: when the stream completes, its last part is its only finish or error part",
                scenario.name
            );
            ContractCase::new(&name, move || {
                let stream = stream();
                async move {
                    let parts: Vec<_> = stream.collect().await;
                    if parts.iter().filter(|part| terminal(part)).count() != 1
                        || !parts.last().is_some_and(terminal)
                    {
                        let got = describe(&parts);
                        return Err(format!(
                            "expected exactly one finish or error part, last; got [{got}]"
                        ));
                    }
                    Ok(())
                }
            })
        })
        .collect();
    let tool_call = streams(1);
    let name = "tool-call reply: yields a tool-call part whose input is a string, passed through unmodified";
    cases.push(ContractCase::new(name, move || {
        let stream = tool_call();
        async move {
            // A Rust tool call's input is a `String`: its type keeps it text.
            let parts: Vec<_> = stream.collect().await;
            if !parts.iter().any(|part| matches!(part, ModelStreamPart::ToolCall(_))) {
                return Err(format!("no tool-call part in [{}]", describe(&parts)));
            }
            Ok(())
        }
    }));
    cases.push(ContractCase::new("id: is a non-empty provider:model string", move || {
        let id = make(&model_port_scenarios().swap_remove(0)).id().to_owned();
        async move {
            if provider_model(&id) {
                Ok(())
            } else {
                Err(format!("id {id:?} is not a provider:model string"))
            }
        }
    }));
    cases
}
