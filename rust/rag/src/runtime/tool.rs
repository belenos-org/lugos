// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! The retrieval tool (ADR 0004, section 3): the retriever as a `read` tool for the model, whose
//! filter adds a clause to the mandatory ones and can never replace them.

use super::retriever::{RetrieveOptions, Retriever};
use futures::FutureExt;
use futures::future::BoxFuture;
use lugos_core::{
    BoxError, Effect, ErrorCode, FilterClause, LugosError, Tool, ToolContext, ToolError,
    ToolErrorCode, ToolOutput, ToolSpec,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

/// What the model sends to the retrieval tool: a query and an optional filter clause of string,
/// number, boolean or `null` values.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct RetrievalInput {
    /// What to search for.
    pub query: String,
    /// Metadata values every passage must have, besides the mandatory filter.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub filter: Option<FilterClause>,
}

/// The issue an invalid input gets.
const INPUT_SHAPE: &str =
    "expected { query: string, filter?: { key: string | number | boolean | null } }";

/// The input as the tool accepts it: `{ query, filter? }` and nothing else, the filter's values
/// scalars.
fn read_input(value: &Value) -> Option<RetrievalInput> {
    let object = value.as_object()?;
    if object.keys().any(|key| key != "query" && key != "filter") {
        return None;
    }
    let query = object.get("query")?.as_str()?.to_owned();
    let filter = match object.get("filter") {
        None => None,
        Some(Value::Object(clause)) if clause.values().all(|v| !v.is_object() && !v.is_array()) => {
            Some(clause.clone())
        }
        Some(_) => return None,
    };
    Some(RetrievalInput { query, filter })
}

/// The name and description of a retrieval tool: start from `RetrievalToolOptions::default()`
/// and assign fields.
#[derive(Debug, Clone, PartialEq, Eq)]
#[non_exhaustive]
pub struct RetrievalToolOptions {
    /// The tool's name; `search` by default.
    pub name: String,
    /// The tool's description, which tells the model to cite passages by id or abstain.
    pub description: String,
}

impl Default for RetrievalToolOptions {
    fn default() -> Self {
        Self {
            name: "search".to_owned(),
            description: "Searches the indexed documents. Returns passages to answer from and cite by id, or abstain: true when nothing relevant enough was found.".to_owned(),
        }
    }
}

/// The retriever as a tool: see [`retrieval_tool`].
pub struct RetrievalTool<C = ()> {
    retriever: Retriever<C>,
    options: RetrievalToolOptions,
}

/// The retriever as a `read` tool for the model. Its result is the citation shape
/// `{ abstain, passages }`; the model's `filter` adds a clause to the mandatory ones and can never
/// replace them, and an input other than `{ query, filter? }` of scalar values is `input_invalid`.
/// A computed mandatory filter receives the run's context; when it returns no clause, the tool
/// call fails with `tool_failed`, as any failure of the embedder or the vector store does.
#[must_use]
pub fn retrieval_tool<C>(
    retriever: Retriever<C>,
    options: RetrievalToolOptions,
) -> RetrievalTool<C> {
    RetrievalTool { retriever, options }
}

impl<C: Send + Sync + 'static> Tool<C> for RetrievalTool<C> {
    fn spec(&self) -> ToolSpec {
        let schema = json!({
            "type": "object",
            "properties": {
                "query": { "type": "string", "description": "What to search for." },
                "filter": {
                    "type": "object",
                    "description": "Optional metadata values every passage must have.",
                    "additionalProperties": { "type": ["string", "number", "boolean", "null"] },
                },
            },
            "required": ["query"],
            "additionalProperties": false,
        });
        ToolSpec {
            name: self.options.name.clone(),
            description: self.options.description.clone(),
            input_schema: schema.as_object().cloned().unwrap_or_default(),
        }
    }

    fn effect(&self) -> Effect {
        Effect::Read
    }

    fn validate(&self, input: Value) -> Result<Value, Vec<String>> {
        match read_input(&input) {
            Some(_) => Ok(input),
            None => Err(vec![INPUT_SHAPE.to_owned()]),
        }
    }

    fn execute(
        &self,
        input: Value,
        ctx: ToolContext<C>,
    ) -> BoxFuture<'static, Result<ToolOutput, BoxError>> {
        let retriever = self.retriever.clone();
        async move {
            let Some(RetrievalInput { query, filter }) = read_input(&input) else {
                let error = ToolError::new(ToolErrorCode::InputInvalid, INPUT_SHAPE);
                return Ok(ToolOutput::Error(error));
            };
            // A run always has a context, so the tool call never lacks one (divergence D-22).
            let options = RetrieveOptions {
                filter: filter.into_iter().collect(),
                context: Some(ctx.context),
            };
            match retriever.retrieve(&query, options).await {
                Ok(retrieval) => Ok(ToolOutput::Value(serde_json::to_value(retrieval)?)),
                Err(error) => match error.downcast_ref::<LugosError>() {
                    Some(lugos) if lugos.code == ErrorCode::ConfigInvalid => Ok(ToolOutput::Error(
                        ToolError::new(ToolErrorCode::ToolFailed, lugos.message.clone()),
                    )),
                    _ => Err(error),
                },
            }
        }
        .boxed()
    }
}
