// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! The connection (ADR 0011, sections 6 to 9; ADR 0027, section 4): A2A 1.0 over JSON-RPC,
//! written on the wire through the caller's `HttpTransport` only; the card read once, and the
//! remote agent as one tool whose every call is one blocking `SendMessage`.

use crate::domain::card::{A2aCardInfo, check_name, describe, read_card, unavailable};
use crate::domain::errors::A2aError;
use crate::domain::jsonrpc::{A2A_VERSION, Reply, read_reply, redirect, send_message};
use crate::domain::origin::{check_origin, is_origin};
use crate::domain::reply::{failed, message_value, task_outcome};
use crate::domain::rounds::start_of;
use crate::domain::url::read;
use futures::future::{self, BoxFuture, Either, select};
use futures::{FutureExt, StreamExt};
use lugos_core::{
    BoxError, Effect, HttpRequest, HttpTransport, Tool, ToolContext, ToolOutput, ToolSpec,
};
use serde_json::{Value, json};
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};

/// The caller's headers, read at each request, the card's included (credentials). Never written
/// into an error.
pub type Headers = Arc<dyn Fn() -> Vec<(String, String)> + Send + Sync>;

/// The caller's policy: whether a tool call with this input needs an approval before any message
/// is sent.
pub type NeedsApproval<C> = Arc<dyn Fn(&Value, &ToolContext<C>) -> bool + Send + Sync>;

/// The options of [`connect_a2a`]: start from [`A2aOptions::new`] and assign fields.
#[non_exhaustive]
pub struct A2aOptions<C = ()> {
    /// The agent's base URL: its card is read at `<url path>/.well-known/agent-card.json`.
    pub url: String,
    /// The caller's transport: the only way out to the network.
    pub transport: Arc<dyn HttpTransport>,
    /// Headers added to every request; `A2A-Version` and `Content-Type` are lugos's.
    pub headers: Option<Headers>,
    /// The tool's name. Default: the card's name, which must then be a valid tool name.
    pub name: Option<String>,
    /// Other origins the card's endpoint may be on, each written as an origin. Default: none.
    pub origins: Vec<String>,
    /// The tool's effect. Default [`Effect::External`].
    pub effect: Effect,
    /// The caller's approval policy. Default: none.
    pub needs_approval: Option<NeedsApproval<C>>,
    /// How many times one tool call may ask for input. Default 10; 0 is refused.
    pub max_rounds: u32,
}

impl<C> A2aOptions<C> {
    /// The options of a connection to the agent at `url` through `transport`.
    pub fn new(url: impl Into<String>, transport: Arc<dyn HttpTransport>) -> Self {
        Self {
            url: url.into(),
            transport,
            headers: None,
            name: None,
            origins: Vec::new(),
            effect: Effect::External,
            needs_approval: None,
            max_rounds: 10,
        }
    }
}

/// The remote agent as one tool, and what its card declares, read once at connection.
#[non_exhaustive]
pub struct A2aConnection<C = ()> {
    /// One tool for the remote agent.
    pub tool: Arc<dyn Tool<C>>,
    /// What the card declares.
    pub card: A2aCardInfo,
}

/// Headers lugos sets; a caller's value would contradict them (ADR 0011, section 6).
const RESERVED: [&str; 2] = ["a2a-version", "content-type"];

/// lugos's headers with the caller's, read now and checked; the caller's win.
fn merged(own: &[(&str, &str)], read: Option<&Headers>) -> Result<Vec<(String, String)>, String> {
    let mut merged: Vec<(String, String)> =
        own.iter().map(|(name, value)| ((*name).to_owned(), (*value).to_owned())).collect();
    for (name, value) in read.map(|read| read()).unwrap_or_default() {
        if RESERVED.contains(&name.to_ascii_lowercase().as_str()) {
            return Err(format!("headers returns {name}, which lugos sets itself"));
        }
        merged.retain(|(key, _)| !key.eq_ignore_ascii_case(&name));
        merged.push((name, value));
    }
    Ok(merged)
}

/// Sends `request`; the status and the body's text. A redirect is refused (D-50).
async fn exchange(
    transport: &dyn HttpTransport,
    request: HttpRequest,
) -> Result<(u16, String), String> {
    let (method, url) = (request.method.clone(), request.url.clone());
    let response = transport.send(request).await.map_err(|error| error.to_string())?;
    if (300..400).contains(&response.status) {
        return Err(redirect(&method, &url, response.status));
    }
    let (mut body, mut chunks) = (Vec::new(), response.body);
    while let Some(chunk) = chunks.next().await {
        body.extend(chunk.map_err(|error| error.to_string())?);
    }
    Ok((response.status, String::from_utf8_lossy(&body).into_owned()))
}

/// Connects to an A2A 1.0 agent over JSON-RPC: reads its card once and returns one tool for it.
///
/// # Errors
///
/// [`A2aError::Unavailable`] when the card cannot be read or is not usable (a 3xx included,
/// never followed), and [`A2aError::ConfigInvalid`] for invalid options, a reserved header, an
/// invalid tool name, or an endpoint on an origin neither the URL's nor listed in `origins`. A
/// URL, an `origins` entry or an endpoint whose scheme is not `http` or `https`, or whose host is
/// not ASCII or has an `xn--` label, is `config_invalid` before any request (D-55).
pub async fn connect_a2a<C: 'static>(options: A2aOptions<C>) -> Result<A2aConnection<C>, A2aError> {
    let invalid =
        || A2aError::ConfigInvalid(format!("the A2A agent URL {} is invalid", options.url));
    // The card is read under the URL's path, whatever its last segment (ADR 0011, section 7).
    let base = read(&options.url).map_err(|_| invalid())?.folder();
    if let Some(bad) = options.origins.iter().find(|entry| !is_origin(entry)) {
        let message = format!("origins holds \"{bad}\", which is not an origin");
        return Err(A2aError::ConfigInvalid(message));
    }
    if options.max_rounds == 0 {
        let message = "maxRounds must be a positive integer, not 0".to_owned();
        return Err(A2aError::ConfigInvalid(message));
    }
    let (href, at) = (base.href(), base.join(".well-known/agent-card.json"));
    let headers = merged(&[("A2A-Version", A2A_VERSION)], options.headers.as_ref())
        .map_err(A2aError::ConfigInvalid)?;
    let request = HttpRequest { method: "GET".to_owned(), url: at.clone(), headers, body: vec![] };
    let card = match exchange(options.transport.as_ref(), request).await {
        Ok((200..=299, text)) => {
            serde_json::from_str(&text).map_err(|e| format!("SyntaxError: {e}"))
        }
        Ok((status, _)) => Err(format!("Error: Failed to fetch Agent Card from {at}: {status}")),
        Err(text) => Err(text),
    };
    let card: Value = card.map_err(|text| {
        unavailable(format!("the agent card under {href} cannot be read: {text}"))
    })?;
    let (card, endpoint) = read_card(&card, &href)?;
    check_origin(&endpoint, &base, &options.origins)?;
    let name = check_name(options.name.as_deref().unwrap_or(&card.name))?;
    let input_schema = json!({
        "type": "object",
        "properties": {
            "message": { "type": "string", "description": "The message to send to the remote agent" },
        },
        "required": ["message"],
        "additionalProperties": false,
    });
    let spec = ToolSpec {
        name: name.clone(),
        description: describe(&card),
        input_schema: input_schema.as_object().cloned().unwrap_or_default(),
    };
    let wire = Wire {
        transport: options.transport,
        headers: options.headers,
        endpoint: endpoint.href(),
        tenant: card.endpoint.tenant.clone(),
        name,
        max_rounds: options.max_rounds,
        ids: AtomicU64::new(0),
    };
    let tool = A2aTool {
        spec,
        effect: options.effect,
        needs_approval: options.needs_approval,
        wire: Arc::new(wire),
    };
    Ok(A2aConnection { tool: Arc::new(tool), card })
}

/// What every tool call of one connection shares.
struct Wire {
    transport: Arc<dyn HttpTransport>,
    headers: Option<Headers>,
    endpoint: String,
    tenant: Option<String>,
    name: String,
    max_rounds: u32,
    /// The last JSON-RPC id sent: ids count from 1 per connection.
    ids: AtomicU64,
}

/// The remote agent as a tool.
struct A2aTool<C> {
    spec: ToolSpec,
    effect: Effect,
    needs_approval: Option<NeedsApproval<C>>,
    wire: Arc<Wire>,
}

/// The run's signal fired before or while the tool call sent its message: the request future is
/// dropped, and nothing more is sent. A Rust signal carries no reason (D-3).
fn aborted() -> BoxError {
    "the A2A tool call was aborted: the run's signal fired".into()
}

impl Wire {
    /// Sends one blocking `SendMessage` and reads its reply; the error text the model reads.
    async fn send(&self, round: u64, message: Value) -> Result<ToolOutput, String> {
        let id = self.ids.fetch_add(1, Ordering::SeqCst) + 1;
        let own = [
            ("Content-Type", "application/json"),
            ("Accept", "application/json"),
            ("A2A-Version", A2A_VERSION),
        ];
        let headers =
            merged(&own, self.headers.as_ref()).map_err(|e| format!("LugosConfigError: {e}"))?;
        let body = send_message(id, message, self.tenant.as_deref());
        let request =
            HttpRequest { method: "POST".to_owned(), url: self.endpoint.clone(), headers, body };
        let (status, text) = exchange(self.transport.as_ref(), request).await?;
        Ok(match read_reply(status, &text, id)? {
            Reply::Message(message) => message_value(&message),
            Reply::Task(task) => task_outcome(&task, &self.name, round, self.max_rounds),
        })
    }
}

impl<C: 'static> Tool<C> for A2aTool<C> {
    fn spec(&self) -> ToolSpec {
        self.spec.clone()
    }

    fn effect(&self) -> Effect {
        self.effect
    }

    fn needs_approval<'a>(
        &'a self,
        input: &'a Value,
        ctx: &'a ToolContext<C>,
    ) -> BoxFuture<'a, Result<bool, BoxError>> {
        let needs = self.needs_approval.as_ref().is_some_and(|needs| needs(input, ctx));
        future::ready(Ok(needs)).boxed()
    }

    fn execute(
        &self,
        input: Value,
        ctx: ToolContext<C>,
    ) -> BoxFuture<'static, Result<ToolOutput, BoxError>> {
        let wire = Arc::clone(&self.wire);
        let (carry, answer, signal) = (ctx.carry, ctx.answer, ctx.signal);
        let key = ctx.idempotency_key;
        async move {
            let send = match start_of(&input, carry.as_ref(), answer.as_ref()) {
                Ok(send) => send,
                Err(refused) => return Ok(refused),
            };
            let mut message = json!({
                "messageId": format!("{key}:{}", send.round),
                "role": "ROLE_USER",
                "parts": [{ "text": send.text }],
            });
            if let Some((task_id, context_id)) = send.task {
                message["taskId"] = json!(task_id);
                message["contextId"] = json!(context_id);
            }
            if signal.is_aborted() {
                return Err(aborted());
            }
            // The signal races the request: when it fires first, the request future is dropped.
            let sent = match select(signal.fired(), wire.send(send.round, message).boxed()).await {
                Either::Left(_) => return Err(aborted()),
                Either::Right((sent, _)) => sent,
            };
            match sent {
                Ok(output) => Ok(output),
                Err(_) if signal.is_aborted() => Err(aborted()),
                Err(text) => Ok(failed(format!("the remote agent {}: {text}", wire.name))),
            }
        }
        .boxed()
    }
}
