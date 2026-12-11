// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! The Rust blocks of `docs/guides/a2a.md` compiled (M22 T9, judgment S8; `lugos-rmf`): this file
//! holds each block, byte for byte but for its indentation, as the body of a function that
//! `cargo test` compiles with the crate's API, between a `BEGIN` and an `END` line, and the test
//! checks that the guide holds the same blocks in the same order. A renamed or removed item breaks
//! the build here; a guide edited alone, or a Rust block added to it alone, fails the test.

use lugos_a2a::A2aError;
use lugos_core::HttpTransport;
use std::sync::Arc;

/// The credential the guide's block reads.
fn partner_token() -> String {
    String::new()
}

/// The guide's first Rust block, as written there; never called: compiling it is the check.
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

/// The line that opens a compiled block, and the one that closes it.
const BEGIN: &str = "// BEGIN the guide's block";
const END: &str = "// END the guide's block";

/// Each Rust block of `markdown` (a fence of backticks or tildes whose info string starts with
/// `rust` or `rs`, at any indentation), each line without the indentation of its fence. The
/// blocks of other languages are skipped whole, so a fence line inside one opens nothing.
fn guide_blocks(markdown: &str) -> Vec<Vec<String>> {
    let mut blocks = Vec::new();
    // The open fence: its indentation, its character and length, and the lines of a Rust block.
    let mut open: Option<(&str, char, usize, Option<Vec<String>>)> = None;
    for line in markdown.lines() {
        let trimmed = line.trim_start();
        let indent = &line[..line.len() - trimmed.len()];
        let mark = trimmed.chars().next().filter(|c| *c == '`' || *c == '~');
        let run = mark.map_or(0, |mark| trimmed.chars().take_while(|c| *c == mark).count());
        match open.take() {
            Some((_, fence, length, lines))
                if mark == Some(fence) && run >= length && trimmed[run..].trim().is_empty() =>
            {
                blocks.extend(lines);
            }
            Some((fence_indent, fence, length, mut lines)) => {
                if let Some(lines) = lines.as_mut() {
                    lines.push(line.strip_prefix(fence_indent).unwrap_or(line).to_owned());
                }
                open = Some((fence_indent, fence, length, lines));
            }
            None if run >= 3 => {
                let info = trimmed[run..].trim();
                let language = info.split([',', ' ', '{']).next().unwrap_or_default();
                let rust = language == "rust" || language == "rs";
                open = mark.map(|mark| (indent, mark, run, rust.then(Vec::new)));
            }
            None => {}
        }
    }
    blocks
}

/// Each block this file compiles, between its `BEGIN` and `END` lines, without the indentation of
/// its `BEGIN` line.
fn compiled_blocks(source: &str) -> Vec<Vec<String>> {
    let mut blocks = Vec::new();
    let mut open: Option<(&str, Vec<String>)> = None;
    for line in source.lines() {
        let trimmed = line.trim_start();
        match open.take() {
            None if trimmed == BEGIN => open = Some((&line[..line.len() - trimmed.len()], vec![])),
            None => {}
            Some((_, lines)) if trimmed == END => blocks.push(lines),
            Some((indent, mut lines)) => {
                lines.push(line.strip_prefix(indent).unwrap_or(line).to_owned());
                open = Some((indent, lines));
            }
        }
    }
    blocks
}

/// FR-RPP15: given the Rust section of docs/guides/a2a.md, when its blocks are compared with
/// the bodies this file compiles, then they are the same blocks, in the same order, line for line
#[test]
fn fr_rpp15_the_guide_block_compiles() {
    let guide = include_str!("../../../docs/guides/a2a.md");
    let source = include_str!("unit_guide.rs");
    let blocks = guide_blocks(guide);
    assert!(!blocks.is_empty(), "docs/guides/a2a.md has no Rust block");
    assert_eq!(blocks, compiled_blocks(source));
}

/// Every Rust block of a guide is read, whatever its indentation and fence, and no other block
#[test]
fn every_rust_block_is_read() {
    let markdown = "Text.\n\n- Item:\n\n  ```rust\n  let a = 1;\n\n  ```\n\n\
        ```ts\n```rust\nno\n```\n\n~~~rs\nlet b = 2;\n~~~\n\n````rust,no_run\n```\nlet c = 3;\n````\n";
    let blocks = vec![
        vec!["let a = 1;".to_owned(), String::new()],
        vec!["let b = 2;".to_owned()],
        vec!["```".to_owned(), "let c = 3;".to_owned()],
    ];
    assert_eq!(guide_blocks(markdown), blocks);
    let source = format!("fn f() {{\n    {BEGIN}\n    let a = 1;\n\n    {END}\n}}\n");
    assert_eq!(compiled_blocks(&source), vec![vec!["let a = 1;".to_owned(), String::new()]]);
}
