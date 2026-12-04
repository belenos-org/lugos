// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! `LugosError` and the forms of the codes and choices the reference writes as strings (ADR 0018,
//! sections 3 and 7).

use lugos_core::{
    ErrorCode, LugosError, ModelRequest, NamedTool, ResponseFormat, SerializableError, ToolChoice,
};
use serde_json::json;
use std::error::Error;

/// A LugosError carries its code, the reference's name and message, and its source.
#[test]
fn a_lugos_error_has_the_reference_names_and_a_source() {
    let cause = std::fmt::Error;
    let error = LugosError::new(ErrorCode::ToolUnknown, "no tool named x").with_source(cause);
    assert_eq!(error.to_string(), "tool_unknown: no tool named x");
    assert_eq!(error.name(), "LugosError");
    assert_eq!(
        error.source().map(ToString::to_string),
        Some(cause.to_string())
    );
    let config = LugosError::config("maxSteps must be a positive integer, not 0");
    assert_eq!(config.name(), "LugosConfigError");
    assert_eq!(config.code, ErrorCode::ConfigInvalid);
    assert!(config.source().is_none());
    assert_eq!(
        SerializableError::from(&config),
        SerializableError {
            name: "LugosConfigError".to_owned(),
            message: "maxSteps must be a positive integer, not 0".to_owned(),
            code: Some("config_invalid".to_owned()),
        }
    );
}

/// Each error code serializes to the reference's string, and as_str agrees with it.
#[test]
fn error_codes_are_the_reference_strings() {
    let codes = [
        (ErrorCode::ConfigInvalid, "config_invalid"),
        (ErrorCode::ConversationFailed, "conversation_failed"),
        (ErrorCode::LeaseLost, "lease_lost"),
        (ErrorCode::ModelIncomplete, "model_incomplete"),
        (ErrorCode::OutputInvalid, "output_invalid"),
        (ErrorCode::ProviderDataInvalid, "provider_data_invalid"),
        (ErrorCode::RequestInvalid, "request_invalid"),
        (ErrorCode::RunConsumed, "run_consumed"),
        (ErrorCode::RunStoreFailed, "run_store_failed"),
        (ErrorCode::ToolCallMissing, "tool_call_missing"),
        (ErrorCode::ToolUnknown, "tool_unknown"),
    ];
    for (code, text) in codes {
        assert_eq!(code.as_str(), text);
        assert_eq!(serde_json::to_value(code).ok(), Some(json!(text)));
        assert_eq!(
            serde_json::from_value::<ErrorCode>(json!(text)).ok(),
            Some(code)
        );
    }
}

/// A model request has the reference's JSON form: tool choices as strings or a named tool, the
/// response format tagged by type, optional limits omitted when absent.
#[test]
fn a_model_request_has_the_reference_form() {
    let mut request = ModelRequest::default();
    assert_eq!(
        serde_json::to_value(&request).ok(),
        Some(json!({
            "messages": [], "tools": [], "toolChoice": "auto",
            "responseFormat": { "type": "text" }
        }))
    );
    request.tool_choice = ToolChoice::Tool(NamedTool {
        name: "answer".to_owned(),
    });
    request.response_format = ResponseFormat::Json {
        schema: serde_json::Map::new(),
    };
    request.max_output_tokens = Some(40);
    let written = json!({
        "messages": [], "tools": [], "toolChoice": { "type": "tool", "name": "answer" },
        "responseFormat": { "type": "json", "schema": {} }, "maxOutputTokens": 40
    });
    assert_eq!(serde_json::to_value(&request).ok(), Some(written.clone()));
    assert_eq!(
        serde_json::from_value::<ModelRequest>(written).ok(),
        Some(request)
    );
    for (text, choice) in [
        ("none", ToolChoice::None),
        ("required", ToolChoice::Required),
    ] {
        assert_eq!(
            serde_json::from_value::<ToolChoice>(json!(text)).ok(),
            Some(choice)
        );
    }
    assert!(serde_json::from_value::<ToolChoice>(json!("any")).is_err());
    assert!(serde_json::from_value::<ToolChoice>(json!({ "type": "auto", "name": "x" })).is_err());
}
