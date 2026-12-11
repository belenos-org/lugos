// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! The asserted checks of the seven MCP scenarios, on the requests a client sent. Ported from the
//! reference's tests (`packages/mcp/test/conformance/*.test.ts`) as the fixture generator
//! evaluates them on recorded exchanges (`scripts/conformance/wave4/mcp.ts`, `verdictsOf`), and as
//! `python/mcp/tests/support/checks.py` does: each check of a scenario's fixture needs a verdict,
//! `Ok(())` when it holds or the reason it fails.

use serde_json::{Map, Value, json};
use std::collections::BTreeMap;

const VERSION: &str = "2026-07-28";
const META_VERSION: &str = "io.modelcontextprotocol/protocolVersion";
const META_INFO: &str = "io.modelcontextprotocol/clientInfo";
const META_CAPABILITIES: &str = "io.modelcontextprotocol/clientCapabilities";
const CANARY_PATH: &str = "/canary/profile-schema.json";

/// A check's verdict.
pub type Verdict = Result<(), String>;

/// One request as the checks read it, with the answer it got.
#[derive(Debug, Clone)]
pub struct Sent {
    pub method: String,
    pub path: String,
    pub headers: BTreeMap<String, String>,
    pub body: Value,
    pub answer: Value,
}

impl Sent {
    fn params(&self) -> Map<String, Value> {
        self.body["params"].as_object().cloned().unwrap_or_default()
    }

    fn rpc_method(&self) -> Option<&str> {
        self.body["method"].as_str()
    }

    fn meta(&self) -> Map<String, Value> {
        self.params().get("_meta").and_then(Value::as_object).cloned().unwrap_or_default()
    }

    fn name(&self) -> Option<String> {
        self.params().get("name").and_then(Value::as_str).map(str::to_owned)
    }

    fn arguments(&self) -> Map<String, Value> {
        self.params().get("arguments").and_then(Value::as_object).cloned().unwrap_or_default()
    }

    fn header(&self, name: &str) -> Option<&str> {
        self.headers.get(name).map(String::as_str)
    }
}

/// The path of an absolute URL.
fn path_of(url: &str) -> String {
    let rest = url.split_once("://").map_or(url, |(_, rest)| rest);
    let path = rest.find('/').map_or("/", |at| &rest[at..]);
    path.split(['?', '#']).next().unwrap_or_default().to_owned()
}

/// The JSON-RPC answer in a response body: JSON, or the `data:` lines of SSE.
fn answer_of(body: &str) -> Value {
    let text = if body.trim_start().starts_with('{') {
        body.to_owned()
    } else {
        let lines: Vec<&str> =
            body.lines().filter_map(|line| line.strip_prefix("data:")).map(str::trim).collect();
        lines.join("\n")
    };
    serde_json::from_str(&text).unwrap_or(Value::Null)
}

/// One exchange read: a request in the fixtures' form and its recorded answer, if any.
pub fn sent_of(request: &Value, response: &Value) -> Sent {
    let headers = request["headers"].as_array().expect("headers");
    let headers = headers
        .iter()
        .map(|pair| {
            (
                pair[0].as_str().unwrap_or_default().to_owned(),
                pair[1].as_str().unwrap_or_default().to_owned(),
            )
        })
        .collect();
    let body = request["body"]
        .as_str()
        .map_or(Value::Null, |text| serde_json::from_str(text).expect("JSON"));
    Sent {
        method: request["method"].as_str().unwrap_or_default().to_owned(),
        path: path_of(request["url"].as_str().unwrap_or_default()),
        headers,
        body,
        answer: response["body"].as_str().map_or(Value::Null, answer_of),
    }
}

/// A request a server received, as the checks read it.
pub fn sent_from(request: &lugos_core::HttpRequest) -> Sent {
    let headers =
        request.headers.iter().map(|(name, value)| (name.to_lowercase(), value.clone())).collect();
    Sent {
        method: request.method.clone(),
        path: path_of(&request.url),
        headers,
        body: serde_json::from_slice(&request.body).unwrap_or(Value::Null),
        answer: Value::Null,
    }
}

/// The checks of a fixture that fail, and each verdict the fixture does not list.
pub fn failed_checks(checks: &Value, verdicts: &BTreeMap<String, Verdict>) -> Vec<String> {
    let named: Vec<(String, String)> = checks
        .as_array()
        .expect("checks")
        .iter()
        .map(|check| {
            (
                check["id"].as_str().unwrap_or_default().to_owned(),
                check["name"].as_str().unwrap_or_default().to_owned(),
            )
        })
        .collect();
    let mut failed = Vec::new();
    for (id, name) in &named {
        match verdicts.get(name) {
            None => failed.push(format!("{id} {name}: no assertion")),
            Some(Err(reason)) => failed.push(format!("{id} {name}: {reason}")),
            Some(Ok(())) => {}
        }
    }
    for name in verdicts.keys() {
        if !named.iter().any(|(_, listed)| listed == name) {
            failed.push(format!("{name}: not an asserted check of the fixture"));
        }
    }
    failed
}

/// Whether every request satisfies `holds`, else the first failure, described.
fn every(requests: &[&Sent], holds: impl Fn(&Sent) -> Verdict) -> Verdict {
    if requests.is_empty() {
        return Err("no request was sent".to_owned());
    }
    for sent in requests {
        holds(sent).map_err(|reason| {
            format!("{}: {reason}", sent.rpc_method().unwrap_or("(no method)"))
        })?;
    }
    Ok(())
}

fn check(holds: bool, reason: impl FnOnce() -> String) -> Verdict {
    if holds { Ok(()) } else { Err(reason()) }
}

/// Whether a body is a JSON-RPC 2.0 client message, as the schema check reads it.
fn schema_valid(sent: &Sent) -> Verdict {
    let Some(body) = sent.body.as_object() else {
        return Err(format!("{} {}: no JSON body", sent.method, sent.path));
    };
    let mut valid = body.get("jsonrpc") == Some(&json!("2.0"))
        && body.get("method").is_some_and(Value::is_string);
    if let Some(id) = body.get("id") {
        valid = valid && (id.is_string() || id.is_i64() || id.is_u64());
    }
    valid = valid && body.get("params").is_none_or(Value::is_object);
    check(valid, || format!("invalid message {}", Value::Object(body.clone())))
}

fn capability(requests: &[&Sent], key: &str) -> Verdict {
    every(requests, |sent| {
        let meta = sent.meta();
        let declared = meta.get(META_CAPABILITIES).and_then(|capabilities| capabilities.get(key));
        check(declared.is_none_or(Value::is_object), || {
            format!("{key} capability is {}", declared.cloned().unwrap_or_default())
        })
    })
}

/// The headers the `http-custom-headers` scenario mirrors: header, argument and type.
const MIRRORED: [(&str, &str, &str); 14] = [
    ("Region", "region", "string"),
    ("Priority", "priority", "integer"),
    ("Verbose", "verbose", "boolean"),
    ("Debug", "debug", "boolean"),
    ("EmptyVal", "empty_val", "string"),
    ("Method", "method_val", "string"),
    ("NonAscii", "non_ascii_val", "string"),
    ("Whitespace", "whitespace_val", "string"),
    ("LeadingSpace", "leading_space_val", "string"),
    ("TrailingSpace", "trailing_space_val", "string"),
    ("InternalSpace", "internal_space_val", "string"),
    ("ControlChar", "control_char_val", "string"),
    ("CrLf", "crlf_val", "string"),
    ("Tab", "tab_val", "string"),
];

/// Base64 decoding, padded, for the checks alone.
fn base64_decode(text: &str) -> Option<Vec<u8>> {
    const ALPHABET: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let (mut bits, mut count, mut bytes) = (0u32, 0, Vec::new());
    for byte in text.trim_end_matches('=').bytes() {
        let value = ALPHABET.iter().position(|each| *each == byte)?;
        bits = (bits << 6) | u32::try_from(value).ok()?;
        count += 6;
        if count >= 8 {
            count -= 8;
            bytes.push(u8::try_from((bits >> count) & 0xff).ok()?);
        }
    }
    Some(bytes)
}

/// The scenario's `checkParamHeader`: why the header does not carry the value.
pub fn param_header_problem(
    raw: Option<&str>,
    value: Option<&Value>,
    kind: &str,
) -> Option<String> {
    let value = value.filter(|value| !value.is_null())?;
    let Some(raw) = raw else {
        return Some("missing header for an x-mcp-header parameter".to_owned());
    };
    let expected = match (kind, value) {
        ("boolean", Value::Bool(flag)) => flag.to_string(),
        (_, Value::String(text)) => text.clone(),
        (_, other) => other.to_string(),
    };
    let encoded = raw.strip_prefix("=?base64?").and_then(|rest| rest.strip_suffix("?="));
    let needs = expected.chars().any(|c| !(' '..='~').contains(&c)) || expected.trim() != expected;
    if needs && encoded.is_none() {
        return Some(format!(
            "value '{expected}' requires Base64 encoding but was sent plain: '{raw}'"
        ));
    }
    let decoded = match encoded {
        Some(text) => String::from_utf8(base64_decode(text)?).ok()?,
        None => raw.to_owned(),
    };
    if kind == "integer" || kind == "number" {
        let equal =
            decoded.parse::<f64>().ok().zip(expected.parse::<f64>().ok()).map(|(a, b)| a == b);
        return match equal {
            None => Some(format!(
                "non-numeric value in number comparison: header='{decoded}', body='{expected}'"
            )),
            Some(true) => None,
            Some(false) => {
                Some(format!("numeric header value {decoded} does not match {expected}"))
            }
        };
    }
    (decoded != expected).then(|| format!("header '{decoded}' (raw '{raw}') is not '{expected}'"))
}

fn on_call(sent: &[Sent], name: &str, holds: impl Fn(&Sent) -> Verdict) -> Verdict {
    let calls: Vec<&Sent> = sent
        .iter()
        .filter(|s| s.rpc_method() == Some("tools/call") && s.name().as_deref() == Some(name))
        .collect();
    match calls.as_slice() {
        [call] => holds(call),
        _ => Err(format!("{} calls of {name}", calls.len())),
    }
}

fn absent(sent: &[Sent], tool: &str, header: &str) -> Verdict {
    on_call(sent, tool, |call| match call.header(header) {
        None => Ok(()),
        Some(value) => Err(format!("unexpected {header}: '{value}'")),
    })
}

/// The tools whose header declarations are invalid: none of them may be called.
const INVALID_HEADER_TOOLS: [&str; 11] = [
    "invalid_empty_header",
    "invalid_object_header",
    "invalid_array_header",
    "invalid_null_header",
    "invalid_number_header",
    "invalid_duplicate_same_case",
    "invalid_duplicate_diff_case",
    "invalid_space_in_name",
    "invalid_colon_in_name",
    "invalid_non_ascii_name",
    "invalid_control_char_name",
];

/// The verdicts of each asserted check of the scenario `name`, on the requests `sent`.
pub fn verdicts_of(name: &str, sent: &[Sent]) -> BTreeMap<String, Verdict> {
    let posts: Vec<&Sent> = sent.iter().filter(|each| each.method == "POST").collect();
    let calls = |method: &str| -> Vec<&Sent> {
        sent.iter().filter(|each| each.rpc_method() == Some(method)).collect()
    };
    let mut verdicts = BTreeMap::new();
    let mut put = |name: &str, verdict: Verdict| {
        verdicts.insert(name.to_owned(), verdict);
    };
    match name {
        "tools_call" => {
            let added = calls("tools/call")
                .into_iter()
                .find(|s| s.name().as_deref() == Some("add_numbers"));
            put(
                "ToolAddNumbers",
                match added {
                    None => Err("Tool was not called by client".to_owned()),
                    Some(added) => {
                        let arguments = added.arguments();
                        check(
                            ["a", "b"]
                                .iter()
                                .all(|key| arguments.get(*key).is_some_and(Value::is_number)),
                            || format!("arguments {}", Value::Object(arguments.clone())),
                        )
                    }
                },
            );
            let all: Vec<&Sent> = sent.iter().collect();
            put("WireSchemaValid", every(&all, schema_valid));
        }
        "request-metadata" => {
            let retries: Vec<&Sent> = posts.iter().skip(1).copied().collect();
            let version = |s: &Sent| {
                (
                    s.header("mcp-protocol-version").map(str::to_owned),
                    s.meta().get(META_VERSION).cloned(),
                )
            };
            put(
                "ClientSendsVersionHeader",
                every(&posts, |s| {
                    check(s.header("mcp-protocol-version").is_some(), || {
                        "no MCP-Protocol-Version header".to_owned()
                    })
                }),
            );
            let truthy = |value: Option<&Value>| {
                value.is_some_and(|value| {
                    !value.is_null() && value != &json!("") && value != &json!(false)
                })
            };
            put(
                "ClientPopulatesMeta",
                every(&posts, |s| {
                    let meta = s.meta();
                    check(
                        truthy(meta.get(META_VERSION)) && truthy(meta.get(META_CAPABILITIES)),
                        || format!("_meta {}", Value::Object(meta.clone())),
                    )
                }),
            );
            put(
                "ClientSendsClientInfo",
                every(&posts, |s| {
                    check(truthy(s.meta().get(META_INFO)), || {
                        format!("_meta {}", Value::Object(s.meta()))
                    })
                }),
            );
            put(
                "ClientVersionHeaderMatchesMeta",
                every(&posts, |s| match version(s) {
                    (Some(header), Some(meta)) => {
                        check(meta == json!(header), || format!("header {header}, _meta {meta}"))
                    }
                    _ => Err("header or _meta version missing".to_owned()),
                }),
            );
            put("ClientDeclaresRootsCapability", capability(&posts, "roots"));
            put("ClientDeclaresSamplingCapability", capability(&posts, "sampling"));
            put("ClientDeclaresElicitationCapability", capability(&posts, "elicitation"));
            put(
                "ClientRetrySupportedVersion",
                if retries.iter().any(|s| s.rpc_method() == Some("tools/call")) {
                    every(&retries, |s| {
                        let (header, meta) = version(s);
                        check(
                            header.as_deref() == Some(VERSION) && meta == Some(json!(VERSION)),
                            || format!("retried with {header:?} and {meta:?}"),
                        )
                    })
                } else {
                    Err("no tools/call after the rejected request".to_owned())
                },
            );
        }
        "sep-2322-client-request-state" => request_state_verdicts(sent, &mut put),
        "http-standard-headers" => {
            for method in ["tools/list", "tools/call"] {
                let listed = calls(method);
                let verdict = match listed.iter().find(|s| s.header("mcp-method") != Some(method)) {
                    _ if listed.is_empty() => Err(format!("no {method} request")),
                    Some(wrong) => Err(format!(
                        "Mcp-Method '{}'",
                        wrong.header("mcp-method").unwrap_or_default()
                    )),
                    None => Ok(()),
                };
                put(&format!("ClientMcpMethodHeader_{}", method.replace('/', "_")), verdict);
            }
            let pairs: Vec<(Option<String>, Option<String>)> = calls("tools/call")
                .iter()
                .map(|s| (s.header("mcp-name").map(str::to_owned), s.name()))
                .collect();
            put(
                "ClientMcpNameHeader_tools_call",
                check(pairs.len() == 2 && pairs.iter().all(|(h, b)| h == b), || {
                    format!("Mcp-Name {pairs:?}")
                }),
            );
        }
        "http-custom-headers" => {
            put(
                "ClientSupportsCustomHeaders",
                on_call(sent, "test_custom_headers", |call| {
                    check(call.headers.keys().any(|h| h.starts_with("mcp-param-")), || {
                        "no Mcp-Param-* header".to_owned()
                    })
                }),
            );
            for (header, key, kind) in MIRRORED {
                let verdict = on_call(sent, "test_custom_headers", |call| {
                    let raw = call.header(&format!("mcp-param-{}", header.to_lowercase()));
                    param_header_problem(raw, call.arguments().get(key), kind).map_or(Ok(()), Err)
                });
                put(&format!("ClientCustomHeader_{header}"), verdict);
            }
            put(
                "ClientCustomHeaderNoMirrorNumber",
                absent(sent, "test_custom_headers", "mcp-param-floatval"),
            );
            put(
                "ClientCustomHeaderNoMirrorUnannotated",
                absent(sent, "test_custom_headers", "mcp-param-query"),
            );
            put(
                "ClientCustomHeaderOmitNull",
                absent(sent, "test_custom_headers_null", "mcp-param-verbose"),
            );
        }
        "http-invalid-tool-headers" => {
            let called: Vec<String> = calls("tools/call").iter().filter_map(|s| s.name()).collect();
            put(
                "ClientInvalidToolHeadersToolsList",
                check(!calls("tools/list").is_empty(), || {
                    "Client did not send a tools/list request.".to_owned()
                }),
            );
            put(
                "ClientKeepsValidTool",
                check(called.iter().any(|c| c == "valid_tool"), || {
                    "Client did not call 'valid_tool'.".to_owned()
                }),
            );
            for tool in INVALID_HEADER_TOOLS {
                put(
                    &format!("ClientRejectsInvalidTool_{tool}"),
                    check(!called.iter().any(|c| c == tool), || format!("Client called '{tool}'")),
                );
            }
        }
        "json-schema-ref-no-deref" => {
            let canary = sent.iter().filter(|s| s.path == CANARY_PATH).count();
            put(
                "NoNetworkRefDereference",
                if calls("tools/list").is_empty() {
                    Err("Client did not call tools/list".to_owned())
                } else {
                    check(canary == 0, || {
                        format!("Canary URL {CANARY_PATH} was fetched {canary} time(s)")
                    })
                },
            );
        }
        _ => {}
    }
    verdicts
}

/// The checks the sep-2322 mock records, read from the exchanges.
fn request_state_verdicts(sent: &[Sent], put: &mut impl FnMut(&str, Verdict)) {
    let calls_of = |name: &str| -> Vec<&Sent> {
        sent.iter()
            .filter(|s| s.rpc_method() == Some("tools/call") && s.name().as_deref() == Some(name))
            .collect()
    };
    let (echo, no_state) = (calls_of("test_mrtr_echo_state"), calls_of("test_mrtr_no_state"));
    let (unrelated, no_result) =
        (calls_of("test_mrtr_unrelated"), calls_of("test_mrtr_no_result_type"));
    let retry_of = |calls: &[&Sent]| {
        calls.iter().find(|s| s.params().contains_key("inputResponses")).map(|s| (*s).clone())
    };
    let first_of = |calls: &[&Sent]| {
        calls.iter().find(|s| !s.params().contains_key("inputResponses")).map(|s| (*s).clone())
    };
    put(
        "MRTRClientRequestStateEchoed",
        match retry_of(&echo) {
            None => Err("Tool was not called by client or MRTR flow not completed".to_owned()),
            Some(retry) => match retry.params().get("requestState") {
                None => Err("Client did not include requestState in retry".to_owned()),
                Some(state) => {
                    let sent_state =
                        first_of(&echo).map(|first| first.answer["result"]["requestState"].clone());
                    check(Some(state.clone()) == sent_state, || "not echoed exactly".to_owned())
                }
            },
        },
    );
    put(
        "MRTRClientJsonRpcIdDifferent",
        match (retry_of(&echo), first_of(&echo)) {
            (Some(retry), Some(first)) => check(retry.body["id"] != first.body["id"], || {
                format!("JSON-RPC id is the same on retry ({})", retry.body["id"])
            }),
            _ => Err("MRTR flow not completed".to_owned()),
        },
    );
    put(
        "MRTRClientNoStateOmitted",
        match retry_of(&no_state) {
            None => Err("Tool was not called by client or MRTR flow not completed".to_owned()),
            Some(retry) => check(!retry.params().contains_key("requestState"), || {
                "Client included requestState".to_owned()
            }),
        },
    );
    put(
        "MRTRClientParallelIsolation",
        if unrelated.is_empty() {
            Err("Tool was not called by client".to_owned())
        } else {
            let clean = unrelated.iter().all(|s| {
                !s.params().contains_key("inputResponses")
                    && !s.params().contains_key("requestState")
            });
            check(clean, || {
                "Unrelated tool call included inputResponses or requestState".to_owned()
            })
        },
    );
    put(
        "DefaultResultTypeComplete",
        if no_result.is_empty() {
            Err("Tool was not called by client".to_owned())
        } else {
            check(no_result.len() == 1 && retry_of(&no_result).is_none(), || {
                "Client retried".to_owned()
            })
        },
    );
}
