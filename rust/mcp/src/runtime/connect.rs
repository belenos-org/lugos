// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! The connection (ADR 0010, sections 1 and 2; ADR 0027, section 3): MCP 2026-07-28 over the
//! caller's transport, every tool listed once and returned as a core `Tool`.

use super::wire::Wire;
use crate::domain::errors::McpError;
use crate::domain::jsonrpc::{RpcError, UNSUPPORTED_VERSION, VERSION, param_headers};
use crate::domain::rounds::{Step, next_of, start_of};
use crate::domain::tools::{
    Declaration, McpToolInfo, check_names, effect_of, failed, header_declarations, output_of,
    reserved,
};
use crate::domain::url::serialised;
use futures::future::{self, BoxFuture, Either, FutureExt};
use lugos_core::{
    BoxError, Effect, HttpTransport, IdGen, RandomIds, Tool, ToolContext, ToolError, ToolErrorCode,
    ToolOutput, ToolSpec,
};
use serde_json::{Map, Value, json};
use std::collections::BTreeMap;
use std::sync::Arc;
use std::sync::atomic::Ordering;

/// The headers added to every request, read at each request (credentials).
pub type HeadersFn = Arc<dyn Fn() -> Vec<(String, String)> + Send + Sync>;
/// A decision on a listed tool: whether `include` keeps it, or whether `trust` trusts its hints.
pub type InfoFn = Arc<dyn Fn(&McpToolInfo) -> bool + Send + Sync>;
/// Whether a tool call's input needs an approval before it runs.
pub type NeedsApproval<C> = Arc<dyn Fn(&Value, &ToolContext<C>) -> bool + Send + Sync>;
/// A tool's `needs_approval`, from what the server declares about it.
pub type ApprovalFn<C> = Arc<dyn Fn(&McpToolInfo) -> NeedsApproval<C> + Send + Sync>;
/// The keys set in `params._meta` of each `tools/call`, read with the tool call's context.
pub type MetaFn<C> = Arc<dyn Fn(&ToolContext<C>) -> Vec<(String, String)> + Send + Sync>;

/// The options of [`connect_mcp`]: start from [`McpOptions::new`] and assign fields.
#[non_exhaustive]
pub struct McpOptions<C = ()> {
    /// The server's endpoint: there is no default server.
    pub url: String,
    /// The caller's HTTP transport: the only way out to the network.
    pub transport: Arc<dyn HttpTransport>,
    /// Headers added to every request, read at each request (credentials). Default: none.
    pub headers: Option<HeadersFn>,
    /// Prepended to every tool name: one per server keeps names apart. Default: none.
    pub prefix: String,
    /// Keeps a listed tool; a dropped tool is not checked. Default: every listed tool.
    pub include: Option<InfoFn>,
    /// Whether the server's annotations may relax a safeguard. Default: never.
    pub trust: Option<InfoFn>,
    /// A tool's effect by its MCP name, whatever the trust; a key no listed tool has is refused.
    pub effects: BTreeMap<String, Effect>,
    /// A tool's `needs_approval`, from what the server declares about it. Default: none.
    pub needs_approval: Option<ApprovalFn<C>>,
    /// How many times one tool call may ask for input; at least 1. Default 10.
    pub max_rounds: u32,
    /// The source of each connection's request id prefix. Default: random UUIDs.
    pub ids: Arc<dyn IdGen>,
    /// Keys set in `params._meta` of each `tools/call`, every round included, read with the tool
    /// call's context at each request, such as a run's trace context. A key the protocol reserves
    /// (`progressToken`, `io.modelcontextprotocol/…`) fails the tool call. Default: none.
    pub meta: Option<MetaFn<C>>,
}

impl<C> McpOptions<C> {
    /// The options of a connection to the server at `url` through `transport`, every other
    /// option at its default.
    pub fn new(url: impl Into<String>, transport: Arc<dyn HttpTransport>) -> Self {
        Self {
            url: url.into(),
            transport,
            headers: None,
            prefix: String::new(),
            include: None,
            trust: None,
            effects: BTreeMap::new(),
            needs_approval: None,
            max_rounds: 10,
            ids: Arc::new(RandomIds::default()),
            meta: None,
        }
    }
}

/// The server's tools, listed once at connection, and [`McpConnection::close`].
pub struct McpConnection<C = ()> {
    /// The server's tools, as plain core tools.
    pub tools: Vec<Arc<dyn Tool<C>>>,
    wire: Arc<Wire>,
}

impl<C> McpConnection<C> {
    /// Ends the connection: a tool call after it fails without sending anything.
    pub fn close(&self) {
        self.wire.closed.store(true, Ordering::SeqCst);
    }
}

/// Connects to an MCP 2026-07-28 server through the caller's transport and lists its tools once.
///
/// # Errors
///
/// `mcp_unavailable` when the server cannot be reached or does not speak 2026-07-28 (no other
/// version is tried, no redirect followed); `config_invalid` for invalid options, a URL that is
/// not `http:` or `https:` with an ASCII host, or invalid tool names, before any request for the
/// options and the URL.
pub async fn connect_mcp<C: Send + Sync + 'static>(
    options: McpOptions<C>,
) -> Result<McpConnection<C>, McpError> {
    let max_rounds = options.max_rounds;
    if max_rounds < 1 {
        return Err(McpError::config(format!(
            "maxRounds must be a positive integer, not {max_rounds}"
        )));
    }
    let url = options.url.clone();
    // Sent as the reference's URL serialises it; the messages name the URL as the caller gave it.
    let Some(target) = serialised(&url, false) else {
        return Err(McpError::config(format!("the MCP server URL {url} is invalid")));
    };
    let wire = Arc::new(Wire {
        url: target,
        transport: options.transport.clone(),
        headers: options.headers.clone(),
        tag: format!("lugos-{}:", options.ids.next_id()),
        closed: false.into(),
        probes: 0.into(),
        next: 0.into(),
    });
    let closing = |error| {
        wire.closed.store(true, Ordering::SeqCst);
        error
    };
    let listed = listed(&wire).await.map_err(|error| {
        closing(McpError::unavailable(format!("MCP server {url}: {}", error.message)))
    })?;
    let tools = tools_of(listed, &options, &wire).map_err(closing)?;
    Ok(McpConnection { tools, wire })
}

/// The SDK's `listMaxPages`: a listing still unfinished after 64 pages fails.
const MAX_PAGES: usize = 64;

/// A listed tool, its listing and its header declarations.
type Listed = Vec<(McpToolInfo, Map<String, Value>, Vec<Declaration>)>;

/// Discovers the server (one corrected probe at most), then lists every page of its tools.
async fn listed(wire: &Wire) -> Result<Listed, RpcError> {
    let mut corrected = false;
    let found = loop {
        match wire.request("server/discover", Map::new(), wire.probe_id(), Vec::new()).await {
            Err(error) if error.code == Some(UNSUPPORTED_VERSION) && !corrected => {
                let supported = error.data.get("supported").and_then(Value::as_array);
                if !supported.is_some_and(|versions| versions.contains(&json!(VERSION))) {
                    return Err(error);
                }
                corrected = true;
            }
            found => break found?,
        }
    };
    let versions = found.get("supportedVersions").and_then(Value::as_array);
    if !versions.is_some_and(|versions| versions.contains(&json!(VERSION))) {
        return Err(RpcError::new(format!("the server does not offer protocol version {VERSION}")));
    }
    let (mut tools, mut cursor, mut previous) = (Vec::new(), None::<Value>, None::<Value>);
    for _ in 0..MAX_PAGES {
        let mut params = Map::new();
        params.extend(cursor.clone().map(|cursor| ("cursor".to_owned(), cursor)));
        let page = wire.request("tools/list", params, wire.request_id(), Vec::new()).await?;
        let listed = page.get("tools").cloned();
        // The SDK's walk: a page repeating the previous page's tools and its own cursor ends it.
        if cursor.is_some() && page.get("nextCursor") == cursor.as_ref() && listed == previous {
            return Ok(tools);
        }
        for tool in listed.as_ref().and_then(Value::as_array).into_iter().flatten() {
            let Some(tool) =
                tool.as_object().filter(|tool| tool.get("name").is_some_and(Value::is_string))
            else {
                return Err(RpcError::new("Invalid result for tools/list: a tool without a name"));
            };
            let declared = match tool.get("inputSchema").and_then(Value::as_object) {
                Some(schema) => header_declarations(schema),
                None => Some(Vec::new()),
            };
            if let Some(declared) = declared {
                tools.push((McpToolInfo::of(tool), tool.clone(), declared));
            }
        }
        previous = listed;
        cursor = page.get("nextCursor").filter(|cursor| cursor.is_string()).cloned();
        if cursor.is_none() {
            return Ok(tools);
        }
    }
    Err(RpcError::new(format!(
        "tools/list: exceeded listMaxPages ({MAX_PAGES}); server pagination did not terminate"
    )))
}

/// Selects, checks and wraps the listed tools (ADR 0010, sections 2 and 3).
fn tools_of<C: Send + Sync + 'static>(
    listed: Listed,
    options: &McpOptions<C>,
    wire: &Arc<Wire>,
) -> Result<Vec<Arc<dyn Tool<C>>>, McpError> {
    if let Some(name) =
        options.effects.keys().find(|name| !listed.iter().any(|(info, ..)| &info.name == *name))
    {
        return Err(McpError::config(format!(
            "effects names \"{name}\", which the MCP server does not list"
        )));
    }
    let kept: Listed = listed
        .into_iter()
        .filter(|(info, ..)| options.include.as_ref().is_none_or(|include| include(info)))
        .collect();
    let names: Vec<String> =
        kept.iter().map(|(info, ..)| format!("{}{}", options.prefix, info.name)).collect();
    check_names(names.iter().map(String::as_str))?;
    let mut tools: Vec<Arc<dyn Tool<C>>> = Vec::new();
    for ((info, tool, declared), name) in kept.into_iter().zip(names) {
        let Some(schema) = tool.get("inputSchema").and_then(Value::as_object).cloned() else {
            return Err(McpError::config(format!(
                "MCP tool \"{}\" has an inputSchema that is not JSON",
                info.name
            )));
        };
        let trusted = options.trust.as_ref().is_some_and(|trust| trust(&info));
        let (effect, idempotent) =
            effect_of(&info, trusted, options.effects.get(&info.name).copied());
        let description = info.description.clone().unwrap_or_default();
        tools.push(Arc::new(McpTool {
            spec: ToolSpec { name, description, input_schema: schema },
            approval: options.needs_approval.as_ref().map(|approval| approval(&info)),
            call: Arc::new(Call {
                name: info.name,
                declared,
                wire: wire.clone(),
                meta: options.meta.clone(),
                max_rounds: options.max_rounds,
            }),
            effect,
            idempotent,
        }));
    }
    Ok(tools)
}

/// What one listed tool's calls send.
struct Call<C> {
    name: String,
    declared: Vec<Declaration>,
    wire: Arc<Wire>,
    meta: Option<MetaFn<C>>,
    max_rounds: u32,
}

impl<C> Call<C> {
    /// Runs the tool call's rounds: each `tools/call` the step asks for, until the server's
    /// result, an ask or an error.
    async fn run(&self, input: Value, ctx: &ToolContext<C>) -> ToolOutput {
        let mut step = start_of(ctx.carry.as_ref(), ctx.answer.as_ref());
        while let Step::Send { round, input_responses, request_state } = step {
            let mut params = Map::new();
            params.insert("name".to_owned(), json!(self.name));
            params.insert("arguments".to_owned(), input.clone());
            params
                .extend(input_responses.map(|responses| ("inputResponses".to_owned(), responses)));
            params.extend(request_state.map(|state| ("requestState".to_owned(), json!(state))));
            let keys = self.meta.as_ref().map(|meta| meta(ctx)).unwrap_or_default();
            if let Some((key, _)) = keys.iter().find(|(key, _)| reserved(key)) {
                return failed(format!("meta returns {key}, a key the MCP protocol reserves"));
            }
            if !keys.is_empty() {
                let keys: Map<String, Value> =
                    keys.into_iter().map(|(key, value)| (key, json!(value))).collect();
                params.insert("_meta".to_owned(), Value::Object(keys));
            }
            // The SDK throws before it sends when the signal has already fired, at every round.
            if ctx.signal.is_aborted() {
                return failed("the tool call was aborted");
            }
            let headers = param_headers(&self.declared, &input);
            let id = self.wire.request_id();
            let result = match self.wire.request("tools/call", params, id, headers).await {
                Ok(result) => result,
                Err(error) => return failed(error.message),
            };
            if result.get("resultType").and_then(Value::as_str) != Some("input_required") {
                return output_of(&result);
            }
            step = next_of(&result, round, self.max_rounds);
        }
        let Step::Done(output) = step else { return failed("the MCP call ended without a result") };
        output
    }
}

/// A listed tool, as a core tool.
struct McpTool<C> {
    spec: ToolSpec,
    effect: Effect,
    idempotent: bool,
    approval: Option<NeedsApproval<C>>,
    call: Arc<Call<C>>,
}

impl<C: Send + Sync + 'static> Tool<C> for McpTool<C> {
    fn spec(&self) -> ToolSpec {
        self.spec.clone()
    }

    fn effect(&self) -> Effect {
        self.effect
    }

    fn idempotent(&self) -> bool {
        self.idempotent
    }

    fn needs_approval<'a>(
        &'a self,
        input: &'a Value,
        ctx: &'a ToolContext<C>,
    ) -> BoxFuture<'a, Result<bool, BoxError>> {
        future::ready(Ok(self.approval.as_ref().is_some_and(|approval| approval(input, ctx))))
            .boxed()
    }

    fn execute(
        &self,
        input: Value,
        ctx: ToolContext<C>,
    ) -> BoxFuture<'static, Result<ToolOutput, BoxError>> {
        let call = self.call.clone();
        async move {
            if call.wire.closed.load(Ordering::SeqCst) {
                return Ok(failed("Not connected"));
            }
            if !input.is_object() {
                let error =
                    ToolError::new(ToolErrorCode::InputInvalid, "the arguments must be an object");
                return Ok(ToolOutput::Error(error));
            }
            // An abort drops the request in flight: the transport's future with it.
            let aborted = ctx.signal.fired();
            match future::select(call.run(input, &ctx).boxed(), aborted).await {
                Either::Left((output, _)) => Ok(output),
                Either::Right(_) => Ok(failed("the tool call was aborted")),
            }
        }
        .boxed()
    }
}
