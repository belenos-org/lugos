// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Which origin the card's endpoint may be on (ADR 0011, section 7): the agent URL's, or one the
//! caller listed.

use super::errors::A2aError;
use super::url::{Url, read};

/// Whether `entry` is an origin, `scheme://host[:port]` as WHATWG serialises it, without a path.
pub(crate) fn is_origin(entry: &str) -> bool {
    read(entry).is_ok_and(|url| url.origin() == entry)
}

/// Refuses an endpoint off the agent URL's origin that the caller did not list.
pub(crate) fn check_origin(endpoint: &Url, base: &Url, origins: &[String]) -> Result<(), A2aError> {
    let origin = endpoint.origin();
    if origin != base.origin() && !origins.iter().any(|listed| listed == origin) {
        return Err(A2aError::ConfigInvalid(format!(
            "the agent card's endpoint is on {origin}, not {}: list it in origins to allow it",
            base.origin()
        )));
    }
    Ok(())
}
