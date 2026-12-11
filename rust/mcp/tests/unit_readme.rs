// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! FR-RPP15: the crate's README, which is also its documentation (`include_str!`), says what a
//! reader must know before using it: the crate is not on crates.io yet and installs from the
//! repository, a 3xx is refused only if the transport returns redirects, and an aborted tool call
//! drops its request. Its example is a doctest the `rs-check` stage runs.

/// FR-RPP15: given rust/mcp/README.md, when its status line, install section and notes are read,
/// then the status line says not published, the install line adds lugos-mcp from the repository
/// and never from crates.io, it has the five sections and a rust example, and it says that a 3xx
/// is refused only if the transport returns redirects (UreqTransport does) and how abort ends a
/// tool call
#[test]
fn fr_rpp15_the_readme_says_what_a_reader_must_know() {
    let text = include_str!("../README.md");
    let status = text.lines().find(|line| line.starts_with("> **Status:")).unwrap_or_default();
    assert!(status.contains("not published"), "status line: {status:?}");
    assert!(text.contains("cargo add --git https://github.com/belenos-org/lugos lugos-mcp"));
    assert!(!text.contains("cargo add lugos-mcp"));
    let sections: Vec<&str> = text.lines().filter(|line| line.starts_with("## ")).collect();
    for section in ["## Purpose", "## Install", "## Example", "## API surface", "## Non-goals"] {
        assert!(sections.contains(&section), "{section}");
    }
    assert!(text.contains("```rust\n"));
    let flat = text.split_whitespace().collect::<Vec<_>>().join(" ");
    assert!(flat.contains("only if the transport returns redirects"), "the 3xx note");
    assert!(flat.contains("`UreqTransport` does"), "the UreqTransport note");
    assert!(flat.contains("drops the request"), "the abort note");
    assert!(flat.contains("`RunHandle::residual()`"), "the residual note");
}
