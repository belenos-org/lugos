// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! The serde forms of media against the reference's `conformance/fixtures/media/wire.json` (ADR
//! 0026 §2): every value read into its type and written back unchanged, and every planted value
//! refused with an error naming its field or variant (divergence D-2).

use lugos_core::{
    AgentEvent, ConversationExchange, JournalEntry, Message, RunRecord, SerializedRunState,
    ToolResult,
};
use serde::Serialize;
use serde::de::DeserializeOwned;
use serde_json::Value;

/// The fixture.
fn fixture() -> Value {
    let path = format!("{}/../../conformance/fixtures/media/wire.json", env!("CARGO_MANIFEST_DIR"));
    let text = std::fs::read_to_string(path).expect("the wire fixture is readable");
    serde_json::from_str(&text).expect("the wire fixture is JSON")
}

/// The type, name and value of each entry of `list` (`cases` or `planted`).
fn entries(list: &str) -> Vec<(String, String, Value)> {
    let fixture = fixture();
    let entries = fixture[list].as_array().expect("a list").clone();
    entries
        .into_iter()
        .map(|entry| {
            let json = entry["json"].as_str().expect("json is a string");
            (
                entry["type"].as_str().expect("a type").to_owned(),
                entry["name"].as_str().expect("a name").to_owned(),
                serde_json::from_str(json).expect("a value is JSON"),
            )
        })
        .collect()
}

/// Deserializes `value` into `T` and serializes it back.
fn round_trip<T: DeserializeOwned + Serialize>(value: &Value) -> Result<Value, String> {
    let parsed: T = serde_json::from_value(value.clone()).map_err(|error| error.to_string())?;
    serde_json::to_value(parsed).map_err(|error| error.to_string())
}

/// Round trips a value through the type the fixture names; a serialized state of a media record
/// is written as the record that holds it.
fn round_trip_as(kind: &str, value: &Value) -> Result<Value, String> {
    match kind {
        "Message" => round_trip::<Message>(value),
        "ToolResult" => round_trip::<ToolResult>(value),
        "AgentEvent" => round_trip::<AgentEvent>(value),
        "JournalEntry" => round_trip::<JournalEntry>(value),
        "ConversationExchange" => round_trip::<ConversationExchange>(value),
        "SerializedRunState" if value.get("state").is_some() => round_trip::<RunRecord>(value),
        "SerializedRunState" => round_trip::<SerializedRunState>(value),
        other => Err(format!("no type reads {other}")),
    }
}

/// FR-PMD6: given media/wire.json (user messages with each part form, tool results of kind
/// content, journal entries with outcome attached, a serialized state) and its planted values (a
/// part with both data and url, one with neither, a part type audio, a kind x), when the Rust
/// port reads and writes back, then every value round-trips byte-equal as canonical JSON and each
/// planted value is an Err naming the field or variant
#[test]
fn every_media_wire_value_round_trips_and_every_planted_one_is_refused() {
    let cases = entries("cases");
    assert_eq!(cases.len(), 10);
    for (kind, name, value) in &cases {
        assert_eq!(round_trip_as(kind, value), Ok(value.clone()), "{kind}: {name}");
    }
    let refusals: Vec<(String, String)> = entries("planted")
        .iter()
        .map(|(kind, name, value)| {
            let error = round_trip_as(kind, value).expect_err(name);
            (name.clone(), error)
        })
        .collect();
    assert_eq!(refusals.len(), 4);
    for (name, error) in &refusals {
        let named = match name.as_str() {
            "a part with both data and url" => "a part holds exactly one of data and url, not both",
            "a part with neither data nor url" => {
                "a part holds exactly one of data and url, not neither"
            }
            "a part of type audio" => "unknown variant `audio`",
            "a tool result of kind x" => "unknown variant `x`",
            other => panic!("no planted value {other}"),
        };
        assert!(error.contains(named), "{name}: {error}");
    }
}
