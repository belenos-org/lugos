// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! FR-PLG13: the crate's README, which is also its documentation (`include_str!`), says what a
//! reader must know before plugging agents into an axum application. Its example is a doctest the
//! `rs-check` stage runs, offline.

/// FR-PLG13: given rust/axum/README.md, when its status line, install section and notes are read,
/// then the status line says not published, the install line adds lugos-axum from the repository
/// and never from crates.io, it has the five sections and a rust example, and it says what axum
/// answers itself, its body limit, that the application waits for what spawn started at shutdown,
/// and how to nest behind an authentication
#[test]
fn fr_plg13_the_readme_says_what_a_reader_must_know() {
    let text = include_str!("../README.md");
    let status = text.lines().find(|line| line.starts_with("> **Status:")).unwrap_or_default();
    assert!(status.contains("not published"), "status line: {status:?}");
    assert!(text.contains("cargo add --git https://github.com/belenos-org/lugos lugos-axum"));
    assert!(!text.contains("cargo add lugos-axum"));
    let sections: Vec<&str> = text.lines().filter(|line| line.starts_with("## ")).collect();
    for section in ["## Purpose", "## Install", "## Example", "## API surface", "## Non-goals"] {
        assert!(sections.contains(&section), "{section}");
    }
    assert!(text.contains("```rust\n"));
    let flat = text.split_whitespace().collect::<Vec<_>>().join(" ");
    let notes =
        ["404", "405", "413", "`DefaultBodyLimit`", "`TaskTracker`", "shut", "`.nest(", "from_fn"];
    for note in notes {
        assert!(flat.contains(note), "the note on {note}");
    }
}
