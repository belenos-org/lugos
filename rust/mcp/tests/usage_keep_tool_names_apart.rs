// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/mcp/test/usage/keep-tool-names-apart.test.ts
//!
//! Task: keep the server's tool names valid and apart from your own. lugos never rewrites a
//! name: one a model cannot call, or a collision, is refused, and `include` or `prefix` fix it.

mod support;

use futures::executor::block_on;
use futures::future::{BoxFuture, FutureExt};
use lugos_core::{
    AgentOptions, BoxError, Budget, Effect, Tool, ToolContext, ToolOutput, ToolSpec, define_agent,
};
use lugos_mcp::{InfoFn, McpConnection, McpError, McpOptions, McpToolInfo, connect_mcp};
use lugos_testing::fake_model;
use serde_json::{Value, json};
use std::sync::Arc;
use support::{McpServer, text_result, tool};

const URL: &str = "http://reports.test/mcp";

fn connect(
    server: &Arc<McpServer>,
    include: Option<InfoFn>,
    prefix: &str,
) -> Result<McpConnection, McpError> {
    let mut options = McpOptions::new(URL, server.clone());
    options.include = include;
    options.prefix = prefix.to_owned();
    block_on(connect_mcp(options))
}

/// Keeps every listed tool but `a.b`.
fn without_dotted() -> Option<InfoFn> {
    Some(Arc::new(|info: &McpToolInfo| info.name != "a.b"))
}

fn names(connection: &McpConnection) -> Vec<String> {
    connection.tools.iter().map(|tool| tool.spec().name).collect()
}

/// The application's own `publish` tool.
struct LocalPublish;

impl Tool for LocalPublish {
    fn spec(&self) -> ToolSpec {
        let input_schema = json!({ "type": "object" }).as_object().cloned().unwrap_or_default();
        ToolSpec {
            name: "publish".to_owned(),
            description: "Publishes locally.".to_owned(),
            input_schema,
        }
    }

    fn effect(&self) -> Effect {
        Effect::Write
    }

    fn execute(
        &self,
        _: Value,
        _: ToolContext,
    ) -> BoxFuture<'static, Result<ToolOutput, BoxError>> {
        futures::future::ready(Ok(ToolOutput::Value(json!("published")))).boxed()
    }
}

/// FR-MCP3: given a tool named a.b, a prefix making a name over 64 characters and a name listed twice, when connectMcp lists them, then each throws LugosConfigError naming the tool; a.b dropped by include and a 64-character name connect, and a clash with a local tool makes defineAgent throw
#[test]
fn fr_mcp3_names_valid_and_apart() {
    let server = Arc::new(
        McpServer::new(
            "reports",
            vec![
                tool("a.b", Some("A name MCP allows and lugos does not."), json!({})),
                tool("publish", Some("Publishes a report."), json!({})),
            ],
        )
        .answering(|_, _, _| Some(Ok(text_result("published")))),
    );

    // lugos never rewrites a name: a.b is refused, and the message names it.
    let error = connect(&server, None, "").err().expect("refused");
    assert_eq!((error.code(), error.name()), ("config_invalid", "LugosConfigError"));
    assert!(error.message().contains("\"a.b\""), "{error}");

    // The check applies to prefix + name, so the prefix counts in the 64 characters.
    let too_long = format!("p{}_", "x".repeat(57)); // 59 characters + publish = 66
    let error = connect(&server, without_dotted(), &too_long).err().expect("refused");
    assert_eq!(error.code(), "config_invalid");
    assert!(error.message().contains(&format!("{too_long}publish")), "{error}");
    let longest = format!("p{}_", "x".repeat(55)); // 57 characters + publish = 64
    let fits = connect(&server, without_dotted(), &longest).expect("connected");
    assert_eq!(names(&fits), [format!("{longest}publish")]);
    fits.close();

    // A server that lists one name twice.
    let twice = Arc::new(McpServer::new(
        "twice",
        vec![tool("twice", None, json!({})), tool("twice", None, json!({}))],
    ));
    let error = connect(&twice, None, "").err().expect("refused");
    assert_eq!(error.code(), "config_invalid");
    assert!(error.message().contains("twice"), "{error}");

    // Without a prefix, the server's publish would take the model's calls to your own publish:
    // define_agent refuses two tools with one name.
    let connection = connect(&server, without_dotted(), "").expect("connected");
    assert_eq!(names(&connection), ["publish"]);
    let mut options = AgentOptions::default();
    options.name = "editor".to_owned();
    options.tools = connection.tools.clone();
    options.tools.push(Arc::new(LocalPublish));
    let refused =
        define_agent(Arc::new(fake_model(vec![])), Budget::new(1), options).err().expect("refused");
    assert_eq!(refused.code.to_string(), "config_invalid");
    assert!(refused.message.contains("publish"), "{}", refused.message);
    connection.close();
}
