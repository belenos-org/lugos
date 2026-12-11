// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! The cassette types: one recorded HTTP exchange, in the reference's JSON form.

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

/// One part of a recorded multipart body: a text field, or a file kept as its size and SHA-256
/// digest, in hexadecimal groups of eight, rather than its bytes.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum CassetteFormField {
    /// A text field.
    Value {
        /// The field's name.
        name: String,
        /// Its text.
        value: String,
    },
    /// A file.
    File {
        /// The field's name.
        name: String,
        /// The file's name.
        filename: String,
        /// Its media type.
        #[serde(rename = "type")]
        media_type: String,
        /// Its size in bytes.
        size: u64,
        /// Its SHA-256 digest, in hexadecimal groups of eight separated by spaces.
        sha256: String,
    },
}

/// A request body: text, or a multipart form as its parts in order, without its boundary.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum CassetteBody {
    /// A text body.
    Text(String),
    /// A multipart form.
    Multipart {
        /// Its parts, in order.
        multipart: Vec<CassetteFormField>,
    },
}

/// The recorded request of a cassette.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CassetteRequest {
    /// The method.
    pub method: String,
    /// The URL, with its userinfo, its key query parameters and key-like values redacted.
    pub url: String,
    /// The headers, with secrets redacted; replay ignores them.
    #[serde(default)]
    pub headers: BTreeMap<String, String>,
    /// The body.
    pub body: CassetteBody,
}

/// The recorded response of a cassette.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CassetteResponse {
    /// The status code.
    pub status: u16,
    /// The headers, with secrets redacted.
    #[serde(default)]
    pub headers: BTreeMap<String, String>,
    /// The body, as text.
    pub body: String,
}

/// One recorded exchange, as written to `<dir>/<nnn>-<method>-<path>.json`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Cassette {
    /// The request.
    pub request: CassetteRequest,
    /// The response.
    pub response: CassetteResponse,
}
