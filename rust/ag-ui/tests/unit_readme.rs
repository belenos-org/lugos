// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! FR-PLG13: the crate's README, which is also its documentation (`include_str!`), says what a
//! reader must know before serving an agent with it. Its example is a doctest the `rs-check`
//! stage runs, offline.

/// FR-PLG13: given rust/ag-ui/README.md, when its status line, install section and notes are read,
/// then the status line says not published, the install line adds lugos-ag-ui from the repository
/// and never from crates.io, it has the five sections and a rust example, and it says where the
/// work of a run goes, that a server must wait for it at shutdown, what a panic does and that an
/// audited agent hands over no residual
#[test]
fn fr_plg13_the_readme_says_what_a_reader_must_know() {
    let text = include_str!("../README.md");
    let status = text.lines().find(|line| line.starts_with("> **Status:")).unwrap_or_default();
    assert!(status.contains("not published"), "status line: {status:?}");
    assert!(text.contains("cargo add --git https://github.com/belenos-org/lugos lugos-ag-ui"));
    assert!(!text.contains("cargo add lugos-ag-ui"));
    let sections: Vec<&str> = text.lines().filter(|line| line.starts_with("## ")).collect();
    for section in ["## Purpose", "## Install", "## Example", "## API surface", "## Non-goals"] {
        assert!(sections.contains(&section), "{section}");
    }
    assert!(text.contains("```rust\n"));
    let flat = text.split_whitespace().collect::<Vec<_>>().join(" ");
    for note in ["`tokio::spawn`", "shut", "panic", "`AuditedAgent`", "residual"] {
        assert!(flat.contains(note), "the note on {note}");
    }
}
