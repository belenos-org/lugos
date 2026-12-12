// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! lugos's own structural check of a `RunAgentInput` body (ADR 0006, section 4): only what the
//! handler relies on is checked, and the other keys are kept as sent, for forward compatibility.

use serde::de::{Deserializer, Error, IntoDeserializer};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

/// A client message: its `role`, and the rest as sent, untrusted and unchecked.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AguiMessage {
    /// Who the client says wrote it.
    pub role: String,
    /// The message's other keys, such as `id` and `content`.
    #[serde(flatten)]
    pub rest: Map<String, Value>,
}

/// How the client settled an interrupt.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum AguiResumeStatus {
    /// Answered, with a payload.
    Resolved,
    /// Given up by the user.
    Cancelled,
}

/// One answer to an interrupt, as the client sent it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AguiResumeEntry {
    /// The interrupt's id: the request id of an approval.
    pub interrupt_id: String,
    /// How it was settled.
    #[serde(deserialize_with = "named")]
    pub status: AguiResumeStatus,
    /// The answer, untrusted and unchecked; `Some(Value::Null)` for JSON `null`.
    #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
    pub payload: Option<Value>,
    /// The entry's other keys.
    #[serde(flatten)]
    pub rest: Map<String, Value>,
}

/// A `RunAgentInput` body that passed the check: non-empty ids, a string `role` in each message,
/// and well-formed `resume` entries.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AguiRunInput {
    /// The client's thread id, not empty.
    #[serde(deserialize_with = "non_empty")]
    pub thread_id: String,
    /// The client's run id, not empty.
    #[serde(deserialize_with = "non_empty")]
    pub run_id: String,
    /// The client's messages.
    pub messages: Vec<AguiMessage>,
    /// The answers of a resume; `None` when the body has no such key.
    #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
    pub resume: Option<Vec<AguiResumeEntry>>,
    /// The other keys (`tools`, `context`, `state`, `forwardedProps`, …), unchecked: they never
    /// reach the model.
    #[serde(flatten)]
    pub rest: Map<String, Value>,
}

fn non_empty<'de, D: Deserializer<'de>>(deserializer: D) -> Result<String, D::Error> {
    let text = String::deserialize(deserializer)?;
    if text.is_empty() { Err(D::Error::custom("an empty id")) } else { Ok(text) }
}

/// Reads a status from its name alone: serde would also take a variant as an object's one key.
fn named<'de, D: Deserializer<'de>>(deserializer: D) -> Result<AguiResumeStatus, D::Error> {
    AguiResumeStatus::deserialize(String::deserialize(deserializer)?.into_deserializer())
}

/// Reads a field that is there: a `null` is a value like any other, never an absence.
fn present<'de, T: Deserialize<'de>, D: Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<T>, D::Error> {
    T::deserialize(deserializer).map(Some)
}

/// The checked body, or `None` when `body` is not an acceptable `RunAgentInput`. A key given
/// twice has its last value, as `JSON.parse` reads it.
pub(crate) fn read_run_input(body: &[u8]) -> Option<AguiRunInput> {
    serde_json::from_slice::<Value>(body).and_then(serde_json::from_value).ok()
}
