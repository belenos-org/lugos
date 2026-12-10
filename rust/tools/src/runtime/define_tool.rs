// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! `define_tool` (ADR 0004, section 2): a core `Tool` from a schema, with output validation, a
//! time limit and a result size cap. Expected outcomes are coded tool errors, never panics.

use crate::domain::schema::{ToolInputSchema, ToolValidator, unknown_type};
use crate::domain::truncation::{minimum_result_bytes, truncate};
use futures::FutureExt;
use futures::future::{BoxFuture, Either, select};
use lugos_core::{
    AbortController, AbortSignal, BoxError, Effect, JsonSchema, LugosError, Tool, ToolContext,
    ToolError, ToolErrorCode, ToolOutput, ToolSpec, json_text, tool_content,
};
use serde::de::DeserializeOwned;
use serde_json::Value;
use std::marker::PhantomData;
use std::sync::Arc;

/// What a defined tool does with its typed input.
pub type Execute<I, C> = Arc<
    dyn Fn(I, ToolContext<C>) -> BoxFuture<'static, Result<ToolOutput, BoxError>> + Send + Sync,
>;

/// Whether a tool call's validated input needs an approval before it runs.
pub type NeedsApproval<C> = Arc<dyn Fn(&Value, &ToolContext<C>) -> bool + Send + Sync>;

/// The caller's timer: a signal that fires after the given milliseconds. lugos has no timer of its
/// own, so a time limit needs one.
pub type TimeoutSignal = Arc<dyn Fn(u64) -> AbortSignal + Send + Sync>;

/// What [`define_tool`] needs: build it with [`ToolDefinition::new`], then assign the optional
/// fields. `I` is the type `execute` receives, deserialized from the checked input. `output`
/// checks what `execute` returns. `timeout_ms` bounds a tool call with the signal
/// `timeout_signal` returns; `max_result_bytes` caps the UTF-8 size of the result's JSON text.
/// `idempotent` declares that executing the tool again with the same `ctx.idempotency_key` has no
/// further effect.
#[non_exhaustive]
pub struct ToolDefinition<I = Value, C = ()> {
    /// The tool's name.
    pub name: String,
    /// What the tool does, for the model.
    pub description: String,
    /// The input's JSON Schema and check.
    pub input: ToolInputSchema,
    /// The check of the returned value.
    pub output: Option<ToolValidator>,
    /// What the tool does to the world.
    pub effect: Effect,
    /// Executing it again with the same idempotency key has no further effect.
    pub idempotent: bool,
    /// Decides whether a tool call needs an approval.
    pub needs_approval: Option<NeedsApproval<C>>,
    /// The time limit of a tool call, in milliseconds; at least 1.
    pub timeout_ms: Option<u64>,
    /// The timer of `timeout_ms`; required with it.
    pub timeout_signal: Option<TimeoutSignal>,
    /// The most UTF-8 bytes of a result's JSON text; at least 64.
    pub max_result_bytes: Option<usize>,
    /// Runs the tool on its typed input.
    pub execute: Execute<I, C>,
}

impl<I, C> ToolDefinition<I, C> {
    /// A definition with no output check, no time limit, no cap, no approval, not idempotent.
    pub fn new<F>(
        name: impl Into<String>,
        description: impl Into<String>,
        input: ToolInputSchema,
        effect: Effect,
        execute: F,
    ) -> Self
    where
        F: Fn(I, ToolContext<C>) -> BoxFuture<'static, Result<ToolOutput, BoxError>>
            + Send
            + Sync
            + 'static,
    {
        Self {
            name: name.into(),
            description: description.into(),
            input,
            output: None,
            effect,
            idempotent: false,
            needs_approval: None,
            timeout_ms: None,
            timeout_signal: None,
            max_result_bytes: None,
            execute: Arc::new(execute),
        }
    }
}

struct Defined<I, C>(Arc<ToolDefinition<I, C>>, JsonSchema, PhantomData<fn() -> I>);

/// Returns a core `Tool` whose input schema is the definition's, unchanged. A value the output
/// check refuses becomes `output_invalid`, a time limit reached `tool_timeout` (the tool's signal
/// fires and its future is dropped, divergence D-8), and a result over `max_result_bytes` a
/// [`TruncatedResult`](crate::TruncatedResult); for tool content, the check and the cap apply to
/// its `output` only. A coded error or a question passes unchanged.
///
/// `execute` receives the input as the type it names, so a wrong use does not compile:
///
/// ```compile_fail,E0308
/// use futures::FutureExt;
/// use lugos_core::{Effect, ToolContext, ToolOutput};
/// use lugos_tools::{ToolDefinition, ToolInputSchema, define_tool};
///
/// #[derive(serde::Deserialize)]
/// struct Trip { city: String }
///
/// let input = ToolInputSchema::new(serde_json::Map::new(), Ok);
/// let definition = ToolDefinition::new("plan_trip", "Plans.", input, Effect::Read,
///     |trip: Trip, _ctx: ToolContext| {
///         let days: u64 = trip.city; // `city` is a string, not a number
///         futures::future::ready(Ok(ToolOutput::Value(days.into()))).boxed()
///     });
/// define_tool(definition);
/// ```
///
/// # Errors
///
/// A `config_invalid` error naming the tool for an input schema that is not a JSON object or
/// that has a `type` JSON Schema does not have (such as `date`), a `timeout_ms` of 0 or without
/// `timeout_signal`, or a `max_result_bytes` below 64.
pub fn define_tool<I, C>(definition: ToolDefinition<I, C>) -> Result<Arc<dyn Tool<C>>, LugosError>
where
    I: DeserializeOwned + Send + 'static,
    C: Send + Sync + 'static,
{
    let name = &definition.name;
    match (definition.timeout_ms, &definition.timeout_signal) {
        (Some(0), _) => {
            return Err(LugosError::config(format!(
                "timeoutMs of {name} must be a positive number, not 0"
            )));
        }
        (Some(_), None) => {
            let message = format!("timeoutMs of {name} needs timeoutSignal: lugos has no timer");
            return Err(LugosError::config(message));
        }
        _ => {}
    }
    let Some(schema) = definition.input.schema.as_object().cloned() else {
        let message = format!("the JSON Schema of the input of {name} is not a JSON object");
        return Err(LugosError::config(message));
    };
    if let Some(kind) = unknown_type(&definition.input.schema) {
        let message = format!(
            "the input schema of {name} has type {kind}, which JSON Schema cannot express: send an ISO string instead (type string, format date-time)"
        );
        return Err(LugosError::config(message));
    }
    let minimum = minimum_result_bytes();
    if let Some(bytes) = definition.max_result_bytes.filter(|bytes| *bytes < minimum) {
        return Err(LugosError::config(format!(
            "maxResultBytes of {name} must be an integer of at least {minimum}, not {bytes}"
        )));
    }
    Ok(Arc::new(Defined(Arc::new(definition), schema, PhantomData)))
}

impl<I: DeserializeOwned + Send + 'static, C: Send + Sync + 'static> Tool<C> for Defined<I, C> {
    fn spec(&self) -> ToolSpec {
        let ToolDefinition { name, description, .. } = &*self.0;
        ToolSpec {
            name: name.clone(),
            description: description.clone(),
            input_schema: self.1.clone(),
        }
    }

    fn effect(&self) -> Effect {
        self.0.effect
    }

    fn idempotent(&self) -> bool {
        self.0.idempotent
    }

    fn validate(&self, input: Value) -> Result<Value, Vec<String>> {
        let checked = (self.0.input.validate)(input)?;
        match serde_json::from_value::<I>(checked.clone()) {
            Ok(_) => Ok(checked),
            Err(error) => Err(vec![error.to_string()]),
        }
    }

    fn needs_approval<'a>(
        &'a self,
        input: &'a Value,
        ctx: &'a ToolContext<C>,
    ) -> BoxFuture<'a, Result<bool, BoxError>> {
        let needs = self.0.needs_approval.as_ref().is_some_and(|needs| needs(input, ctx));
        futures::future::ready(Ok(needs)).boxed()
    }

    fn execute(
        &self,
        input: Value,
        ctx: ToolContext<C>,
    ) -> BoxFuture<'static, Result<ToolOutput, BoxError>> {
        let definition = Arc::clone(&self.0);
        async move {
            // Tool content: its `output` alone is checked and capped; its parts go as they are.
            let (value, content) = match bounded(&definition, input, ctx).await? {
                ToolOutput::Value(value) => (value, None),
                ToolOutput::Content { content, output } => (output, Some(content)),
                other => return Ok(other),
            };
            let name = &definition.name;
            let value = match &definition.output {
                None => value,
                Some(check) => match check(value).await? {
                    Ok(valid) => valid,
                    Err(issues) => {
                        let message =
                            format!("{name} returned an invalid value: {}", issues.join("; "));
                        return Ok(ToolError::new(ToolErrorCode::OutputInvalid, message).into());
                    }
                },
            };
            let json = json_text(&value);
            let value = match definition.max_result_bytes {
                Some(max) if json.len() > max => truncate(&json, max),
                _ => value,
            };
            Ok(match content {
                Some(content) => tool_content(content, value),
                None => ToolOutput::Value(value),
            })
        }
        .boxed()
    }
}

/// Executes the tool, within its time limit when it has one: the tool's signal fires when the
/// run's does or when the limit is reached, which gives `tool_timeout` at once.
async fn bounded<I: DeserializeOwned, C>(
    definition: &ToolDefinition<I, C>,
    input: Value,
    mut ctx: ToolContext<C>,
) -> Result<ToolOutput, BoxError> {
    let input = match serde_json::from_value::<I>(input) {
        Ok(input) => input,
        Err(error) => {
            let message = format!("Invalid input: {error}");
            return Ok(ToolError::new(ToolErrorCode::InputInvalid, message).into());
        }
    };
    let (Some(ms), Some(timeout_signal)) = (definition.timeout_ms, &definition.timeout_signal)
    else {
        return (definition.execute)(input, ctx).await;
    };
    let timer = timeout_signal(ms);
    let controller = AbortController::new();
    let run_signal = std::mem::replace(&mut ctx.signal, controller.signal());
    let relay = controller.clone();
    let work = (definition.execute)(input, ctx);
    // The run's abort reaches the tool through its signal; an abort is not a timeout.
    let work = async move {
        match select(run_signal.fired(), work).await {
            Either::Left(((), work)) => {
                relay.abort();
                work.await
            }
            Either::Right((done, _)) => done,
        }
    };
    match select(timer.fired(), work.boxed()).await {
        Either::Left(_) => {
            controller.abort();
            let message = format!("{} timed out after {ms} ms", definition.name);
            Ok(ToolError::new(ToolErrorCode::ToolTimeout, message).into())
        }
        Either::Right((done, _)) => done,
    }
}
