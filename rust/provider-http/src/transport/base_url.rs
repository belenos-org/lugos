// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! The provider's base URL, joined with each endpoint's path, hand-written (ADR 0018, section 7).

use lugos_core::LugosError;

/// A base URL split into its root, without its query and trailing slashes, and its query (`?…`,
/// or `""`), which every joined URL keeps after the path.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BaseUrl {
    root: String,
    query: String,
}

/// Whether `text` reads as an absolute URL: a scheme (a letter, then letters, digits, `+`, `-`
/// or `.`) and a colon, and for the special schemes of the WHATWG URL standard but `file` a
/// non-empty host. The rest of the standard's parsing (ports, IP addresses, percent-encoding) is
/// left to the caller's client.
fn is_absolute(text: &str) -> bool {
    let Some((scheme, rest)) = text.split_once(':') else { return false };
    let mut letters = scheme.chars();
    let named = letters.next().is_some_and(|first| first.is_ascii_alphabetic())
        && letters.all(|letter| letter.is_ascii_alphanumeric() || "+-.".contains(letter));
    let special = ["http", "https", "ws", "wss", "ftp"];
    if !named || !special.iter().any(|name| scheme.eq_ignore_ascii_case(name)) {
        return named;
    }
    let authority = rest.trim_start_matches(['/', '\\']);
    let authority = &authority[..authority.find(['/', '\\', '?', '#']).unwrap_or(authority.len())];
    let host = authority.rsplit_once('@').map_or(authority, |(_, host)| host);
    !host.is_empty()
}

impl BaseUrl {
    /// Reads `text`, which must be an absolute URL without a fragment; a `config_invalid`
    /// [`LugosError`] otherwise, with the reference's messages.
    pub fn parse(text: &str) -> Result<Self, LugosError> {
        if !is_absolute(text) {
            return Err(LugosError::config("httpProvider: baseURL must be an absolute URL"));
        }
        if text.contains('#') {
            return Err(LugosError::config("httpProvider: baseURL must not have a fragment"));
        }
        let (path, query) = text.split_at(text.find('?').unwrap_or(text.len()));
        Ok(Self { root: path.trim_end_matches('/').to_owned(), query: query.to_owned() })
    }

    /// The URL of `path` (which starts with `/`): the root, the path, then the query.
    pub fn join(&self, path: &str) -> String {
        format!("{}{path}{}", self.root, self.query)
    }
}
