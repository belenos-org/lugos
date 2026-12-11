// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! The Rust block of `docs/guides/a2a.md` compiled (M22 T9, judgment S8): this file holds the block,
//! byte for byte but for its indentation, as the body of a function that `cargo test` compiles
//! with the crate's API, and the test checks that the guide still holds the same block. A renamed
//! or removed item breaks the build here; a guide edited alone fails the test.

use lugos_a2a::A2aError;
use lugos_core::HttpTransport;
use std::sync::Arc;

/// The credential the guide's block reads.
fn partner_token() -> String {
    String::new()
}

/// The guide's block, as written there; never called: compiling it is the check.
#[allow(dead_code, unused_variables)]
#[rustfmt::skip]
async fn guide(transport: Arc<dyn HttpTransport>) -> Result<(), A2aError> {
    // BEGIN the guide's block
    use lugos_a2a::{A2aOptions, NeedsApproval, connect_a2a};
    use lugos_core::ToolContext;
    use serde_json::Value;
    use std::sync::Arc;

    // `transport` is your Arc<dyn HttpTransport>; `partner_token` reads your current credential.
    let mut options: A2aOptions = A2aOptions::new("https://hotels.example", transport);
    options.headers = Some(Arc::new(|| vec![("authorization".to_owned(), format!("Bearer {}", partner_token()))]));
    options.name = Some("hotel_booking".to_owned());
    let always: NeedsApproval<()> = Arc::new(|_: &Value, _: &ToolContext| true);
    options.needs_approval = Some(always); // booking spends money: a person approves each tool call
    let hotels = connect_a2a(options).await?;
    // Give `hotels.tool` to your agent; `hotels.card` is what the card declares.
    // END the guide's block
    Ok(())
}

/// The guide's Rust block, without the two spaces of its list item.
fn guide_block(guide: &str) -> Vec<String> {
    let start = guide.find("\n  ```rust\n").expect("a Rust block") + "\n  ```rust\n".len();
    let end = start + guide[start..].find("\n  ```\n").expect("its end");
    guide[start..end]
        .lines()
        .map(|line| line.strip_prefix("  ").unwrap_or(line).to_owned())
        .collect()
}

/// The body this file compiles, without the four spaces of its function.
fn compiled_block(source: &str) -> Vec<String> {
    let start = source.find("// BEGIN the guide's block\n").expect("a start")
        + "// BEGIN the guide's block\n".len();
    let end = start + source[start..].find("    // END the guide's block").expect("an end");
    source[start..end]
        .lines()
        .map(|line| line.strip_prefix("    ").unwrap_or(line).to_owned())
        .collect()
}

/// FR-RPP15: given the Rust section of docs/guides/a2a.md, when its block is compared with the body this
/// file compiles, then they are the same lines
#[test]
fn fr_rpp15_the_guide_block_compiles() {
    let guide = include_str!("../../../docs/guides/a2a.md");
    let source = include_str!("unit_guide.rs");
    assert_eq!(guide_block(guide), compiled_block(source));
}
