// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! The pure rules of the agent card (ADR 0011, section 7): what lugos reads from it, which
//! interface it selects, and the tool's name.

use super::errors::A2aError;
use super::url::{Refused, Url, read};
use serde_json::Value;

/// What the remote agent's card declares, as lugos read it at connection.
#[derive(Debug, Clone, PartialEq, Eq)]
#[non_exhaustive]
pub struct A2aCardInfo {
    /// The card's name.
    pub name: String,
    /// The card's description, if it has a non-empty one.
    pub description: Option<String>,
    /// The card's version, if it has a non-empty one.
    pub version: Option<String>,
    /// The JSON-RPC 1.0 interface lugos selected: every message goes there.
    pub endpoint: A2aEndpoint,
    /// The card's skills, untrusted text; a skill without a name is skipped.
    pub skills: Vec<A2aSkill>,
}

/// The interface lugos selected.
#[derive(Debug, Clone, PartialEq, Eq)]
#[non_exhaustive]
pub struct A2aEndpoint {
    /// Its URL, as the card writes it.
    pub url: String,
    /// Its protocol version, `1.0` or a patch of it.
    pub protocol_version: String,
    /// Its tenant, sent in every request's `params.tenant`.
    pub tenant: Option<String>,
}

/// One skill of the card, as untrusted text.
#[derive(Debug, Clone, PartialEq, Eq)]
#[non_exhaustive]
pub struct A2aSkill {
    /// Its name.
    pub name: String,
    /// Its description, if it has a non-empty one.
    pub description: Option<String>,
}

fn version(entry: &Value) -> Option<&str> {
    entry.get("protocolVersion").and_then(Value::as_str)
}

/// A non-empty string.
pub(crate) fn text(value: Option<&Value>) -> Option<String> {
    value.and_then(Value::as_str).filter(|text| !text.is_empty()).map(str::to_owned)
}

/// The error of an agent lugos cannot use.
pub(crate) fn unavailable(message: String) -> A2aError {
    A2aError::Unavailable(message)
}

/// The card as lugos uses it, with its endpoint read; `a2a_unavailable` when it is not valid for
/// lugos, `config_invalid` when the endpoint is in a class of D-55, before its origin is read.
pub(crate) fn read_card(card: &Value, at: &str) -> Result<(A2aCardInfo, Url), A2aError> {
    let Some(name) = text(card.get("name")) else {
        return Err(unavailable(format!(
            "the agent card at {at} is not a JSON object with a name"
        )));
    };
    let Some(interfaces) = card.get("supportedInterfaces").and_then(Value::as_array) else {
        return Err(unavailable(format!("the agent card at {at} has no supportedInterfaces")));
    };
    let Some(selected) = interfaces.iter().find(|entry| {
        entry.get("protocolBinding").and_then(Value::as_str) == Some("JSONRPC")
            && version(entry).is_some_and(|v| v == "1.0" || v.starts_with("1.0."))
    }) else {
        let message = format!("the agent card at {at} declares no JSON-RPC interface at A2A 1.0");
        return Err(unavailable(message));
    };
    let url = selected.get("url").and_then(Value::as_str).unwrap_or_default();
    let endpoint = match read(url) {
        Ok(endpoint) => endpoint,
        Err(Refused::D55) => {
            return Err(A2aError::ConfigInvalid(format!(
                "the agent card's endpoint {url} is not on an origin lugos reads: its scheme must be http or https, and its host ASCII with no xn-- label (D-55)"
            )));
        }
        Err(Refused::Invalid) => {
            let message =
                format!("the agent card at {at} declares an interface URL that is not absolute");
            return Err(unavailable(message));
        }
    };
    let skills =
        card.get("skills").and_then(Value::as_array).map(Vec::as_slice).unwrap_or_default();
    let skills = skills.iter().filter_map(|skill| {
        let name = text(skill.get("name"))?;
        Some(A2aSkill { name, description: text(skill.get("description")) })
    });
    let info = A2aCardInfo {
        name,
        description: text(card.get("description")),
        version: text(card.get("version")),
        endpoint: A2aEndpoint {
            url: url.to_owned(),
            protocol_version: version(selected).unwrap_or_default().to_owned(),
            tenant: text(selected.get("tenant")),
        },
        skills: skills.collect(),
    };
    Ok((info, endpoint))
}

/// Refuses a tool name a model cannot call, `^[a-zA-Z0-9_-]{1,64}$`: lugos never rewrites a name.
pub(crate) fn check_name(name: &str) -> Result<String, A2aError> {
    let valid = |c: char| c.is_ascii_alphanumeric() || c == '_' || c == '-';
    if name.is_empty() || name.chars().count() > 64 || !name.chars().all(valid) {
        return Err(A2aError::ConfigInvalid(format!(
            "the A2A tool name \"{name}\" does not match ^[a-zA-Z0-9_-]{{1,64}}$: give one with the name option"
        )));
    }
    Ok(name.to_owned())
}

/// The card's description followed by each skill's name and description.
pub(crate) fn describe(card: &A2aCardInfo) -> String {
    let mut lines = vec![card.description.clone().unwrap_or_default()];
    if !card.skills.is_empty() {
        lines.push("Skills:".to_owned());
    }
    for skill in &card.skills {
        let said = skill.description.as_ref().map(|said| format!(": {said}")).unwrap_or_default();
        lines.push(format!("- {}{said}", skill.name));
    }
    lines.join("\n").trim().to_owned()
}
