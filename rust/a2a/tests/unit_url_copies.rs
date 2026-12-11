// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! The two copies of the WHATWG URL serialisation (M22 T9, judgment N-D2): lugos-a2a's
//! `domain/url.rs` and lugos-mcp's each hold it, since the crates share no crate but the core,
//! whose size it would exceed. This test reads both files and fails when a function of the copy,
//! doc comment included, differs from the other or is missing from one.
//!
//! The host readers are themselves copies of lugos-core's `domain/content.rs`, whose media rule
//! reads URLs the same way (D-54). They are compared with the core's too: the four readers in both
//! crates, and `domain` in lugos-a2a, which applies D-55 in `read` before it. lugos-mcp's `domain`
//! is not compared with the core's: it folds D-55 in (an ASCII name without an `xn--` label), so its
//! doc comment and its first condition differ by design.

/// The functions both files hold alike: the serialisation, and the readers it relies on.
const COPIED: [&str; 10] = [
    "encoded",
    "userinfo_text",
    "path_text",
    "rest_text",
    "name_text",
    "ipv6_text",
    "ipv4_number",
    "percent_decode",
    "ipv6_address",
    "ipv6_pieces",
];

/// The functions lugos-core's `content.rs` holds that both crates copy.
const CORE_READERS: [&str; 4] = ["ipv4_number", "percent_decode", "ipv6_address", "ipv6_pieces"];

/// The function `name` of `source`: its doc comment, its signature and its body up to the `}` that
/// closes it at the start of a line, or `None` when `source` has no such function.
fn function(source: &str, name: &str) -> Option<String> {
    let lines: Vec<&str> = source.lines().collect();
    let start = lines.iter().position(|line| line.starts_with(&format!("fn {name}(")))?;
    let first = (0..start).rev().take_while(|&index| lines[index].starts_with("///")).last();
    let end = start + lines[start..].iter().position(|line| *line == "}")?;
    Some(lines[first.unwrap_or(start)..=end].join("\n"))
}

/// The URL serialisation of lugos-a2a and lugos-mcp are the same text, function by function
#[test]
fn the_url_serialisation_copies_are_equal() {
    let a2a = include_str!("../src/domain/url.rs");
    let mcp = include_str!("../../mcp/src/domain/url.rs");
    for name in COPIED {
        let ours = function(a2a, name);
        assert!(ours.is_some(), "lugos-a2a's url.rs has no fn {name}");
        assert_eq!(ours, function(mcp, name), "fn {name} differs between the two copies");
    }
}

/// The host readers of lugos-a2a and lugos-mcp are the core's text, and lugos-a2a's domain too
#[test]
fn the_host_readers_are_the_cores() {
    let core = include_str!("../../core/src/domain/content.rs");
    let a2a = include_str!("../src/domain/url.rs");
    let mcp = include_str!("../../mcp/src/domain/url.rs");
    let copies =
        CORE_READERS.iter().flat_map(|name| [("lugos-a2a", a2a, *name), ("lugos-mcp", mcp, *name)]);
    for (crate_name, copy, name) in copies.chain([("lugos-a2a", a2a, "domain")]) {
        let original = function(core, name);
        assert!(original.is_some(), "lugos-core's content.rs has no fn {name}");
        assert_eq!(
            function(copy, name),
            original,
            "fn {name} of {crate_name} differs from the core's"
        );
    }
}

/// The reader of this test finds a function with its doc comment, and nothing for a missing one
#[test]
fn the_reader_finds_a_function() {
    let source = "/// Doc.\n/// More.\nfn one(x: u8) -> u8 {\n    x\n}\n\nfn two() {}\n";
    assert_eq!(
        function(source, "one").as_deref(),
        Some("/// Doc.\n/// More.\nfn one(x: u8) -> u8 {\n    x\n}")
    );
    assert_eq!(function(source, "three"), None);
}
