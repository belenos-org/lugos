// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! `multipart/form-data` bodies (RFC 7578), hand-written (ADR 0018, section 7).

use crate::transport::base64::base64url;

/// One part of a form.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FormPart {
    /// A text field.
    Text {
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
        media_type: String,
        /// Its bytes.
        bytes: Vec<u8>,
    },
}

/// A boundary drawn from `random`, a number in [0, 1): `lugos-` and 18 drawn bytes in base64url,
/// a token that needs no quotes and that a part's content matches with negligible probability.
pub fn boundary(random: &dyn Fn() -> f64) -> String {
    let bytes: Vec<u8> = (0..18).map(|_| (random() * 256.0) as u8).collect();
    format!("lugos-{}", base64url(&bytes))
}

/// The `content-type` header of a form with `boundary`.
pub fn content_type(boundary: &str) -> String {
    format!("multipart/form-data; boundary={boundary}")
}

/// A name or file name inside the quotes of a disposition: `"`, CR and LF percent-encoded, as
/// the HTML standard encodes form data.
fn quoted(name: &str) -> String {
    name.replace('"', "%22").replace('\r', "%0D").replace('\n', "%0A")
}

/// The body of a form with `parts`, in order, delimited by `boundary`.
pub fn encode_form(parts: &[FormPart], boundary: &str) -> Vec<u8> {
    let mut body = Vec::new();
    for part in parts {
        let disposition = format!("--{boundary}\r\nContent-Disposition: form-data; name=");
        let (head, content) = match part {
            FormPart::Text { name, value } => {
                (format!("{disposition}\"{}\"\r\n\r\n", quoted(name)), value.as_bytes())
            }
            FormPart::File { name, filename, media_type, bytes } => {
                let (name, filename) = (quoted(name), quoted(filename));
                let head = format!("{disposition}\"{name}\"; filename=\"{filename}\"\r\n");
                (format!("{head}Content-Type: {media_type}\r\n\r\n"), bytes.as_slice())
            }
        };
        body.extend_from_slice(head.as_bytes());
        body.extend_from_slice(content);
        body.extend_from_slice(b"\r\n");
    }
    body.extend_from_slice(format!("--{boundary}--\r\n").as_bytes());
    body
}
