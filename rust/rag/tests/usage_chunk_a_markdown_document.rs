// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/rag/test/usage/chunk-a-markdown-document.test.ts
//!
//! Task: cut a Markdown document into chunks before embedding it. `index_documents` calls
//! `chunk_markdown` for you; call it yourself to preview the chunks of a document and pick `size`
//! and `overlap`. Sizes count Unicode code points.

use lugos_core::ErrorCode;
use lugos_rag::{Chunk, ChunkOptions, chunk_markdown};

fn chunk(content: &str, heading_path: &[&str]) -> Chunk {
    Chunk {
        content: content.to_owned(),
        heading_path: heading_path.iter().map(|title| (*title).to_owned()).collect(),
    }
}

fn chunks(markdown: &str, size: usize, overlap: usize) -> Vec<Chunk> {
    chunk_markdown(markdown, ChunkOptions { size, overlap }).expect("valid options")
}

fn contents(markdown: &str, size: usize, overlap: usize) -> Vec<String> {
    chunks(markdown, size, overlap).into_iter().map(|chunk| chunk.content).collect()
}

/// FR-R4: given a Markdown article with a preamble, sibling sections, a long code block and a long
/// word, when chunked with size 40 and overlap 12, then other chunks fit 40 code points, overlap at
/// most 12 on word boundaries, carry their headings and repeat, and an overlap equal to size
/// throws
#[test]
fn an_article_in_chunks_of_forty() {
    let article = [
        "Tides rise and fall twice a day.",
        "",
        "# Tides",
        "",
        "## Causes",
        "",
        "The Moon pulls the near side of the sea, and the far side lags behind it.",
        "",
        "```ts",
        "# not a heading: a comment in a code block",
        "const hours = 12.42",
        "```",
        "",
        "## Effects",
        "",
        "Harbours plan around high water.",
        "Pneumonoultramicroscopicsilicovolcanoconiosis is a long word.",
    ]
    .join("\n");
    let options = ChunkOptions { size: 40, overlap: 12 };

    let result = chunk_markdown(&article, options).expect("valid options");

    let causes = ["Tides", "Causes"];
    let effects = ["Tides", "Effects"];
    assert_eq!(
        result,
        [
            chunk("Tides rise and fall twice a day.", &[]),
            chunk("The Moon pulls the near side of the sea,", &causes),
            // The next chunk starts with the last words of the previous one: "of the sea," (11).
            chunk("of the sea, and the far side lags behind", &causes),
            chunk("lags behind it.", &causes),
            chunk(
                "```ts\n# not a heading: a comment in a code block\nconst hours = 12.42\n```",
                &causes,
            ),
            chunk("Harbours plan around high water.", &effects),
            chunk("Pneumonoultramicroscopicsilicovolcanoconiosis", &effects),
            chunk("is a long word.", &effects),
        ]
    );
    assert_eq!(chunk_markdown(&article, options).expect("valid"), result);

    let error = chunk_markdown(&article, ChunkOptions { size: 40, overlap: 40 }).expect_err("40");
    assert_eq!(error.code, ErrorCode::ConfigInvalid);
}

/// given sections longer than size, when they are chunked, then a cut falls on a paragraph break
/// first, then on a line break, then between words, and a character outside the BMP, such as an
/// emoji, counts once
#[test]
fn cuts_fall_on_the_strongest_boundary() {
    // The paragraph break comes first, although the first line would fit with "cc dd".
    assert_eq!(contents("aa bb\n\ncc dd\nee ff gg", 16, 0), ["aa bb", "cc dd\nee ff gg"]);
    // No paragraph break: the line break, then a space.
    assert_eq!(contents("aa bb\ncc dd ee ff gg", 12, 0), ["aa bb", "cc dd ee ff", "gg"]);
    // Six code points fit in a chunk of size 6, though they take eleven UTF-16 units.
    assert_eq!(contents("🎭🎭🎭 🎭🎭", 6, 0), ["🎭🎭🎭 🎭🎭"]);
    assert_eq!(contents("🎭🎭🎭 🎭🎭", 5, 0), ["🎭🎭🎭", "🎭🎭"]);
}

/// given headings of several levels, closing hashes, a title ending in #, fences of backticks and
/// tildes and an unclosed fence, when the document is chunked, then a heading replaces those of
/// its level and deeper, a heading line inside a fence is code, a fence closes only on a line
/// holding a long enough run of its own character alone, and an unclosed fence runs to the end
#[test]
fn headings_and_fences() {
    let markdown = "# A\n### C ###\nc\n## B\nb\n## C#\nsharp\n# D\nd";
    assert_eq!(
        chunks(markdown, 10, 0),
        [
            chunk("c", &["A", "C"]),      // " ###" closes the heading: it is dropped
            chunk("b", &["A", "B"]),      // B replaces C, which is deeper
            chunk("sharp", &["A", "C#"]), // "#" without a space before it is text
            chunk("d", &["D"]),
        ]
    );

    // `#tag` lacks the space and seven hashes are too many: neither is a heading.
    assert_eq!(chunks("#tag\n####### seven", 40, 0), [chunk("#tag\n####### seven", &[])]);

    // A four-backtick fence is not closed by three backticks or by tildes.
    let fence = "````md\n# not a heading\n```\n~~~~\n````";
    assert_eq!(
        chunks(&format!("# Real\n{fence}\nafter"), 100, 0),
        [chunk(&format!("{fence}\nafter"), &["Real"])]
    );
    // A fence closes only on a line holding its marker alone: "```python" inside it is code.
    let nested = "```md\n```python\n# a comment\n```";
    assert_eq!(
        chunks(&format!("# Real\n{nested}\nafter"), 100, 0),
        [chunk(&format!("{nested}\nafter"), &["Real"])]
    );

    // A fence left open swallows the rest of the document, headings included.
    assert_eq!(
        contents("before\n~~~\ncode\n# still code\n\n", 10, 0),
        ["before", "~~~\ncode\n# still code"]
    );
}

/// given CR or CRLF line endings, an empty document, headings without text, and a word that would
/// not fit after the overlap, when the document is chunked, then line endings read as LF, empty
/// sections give no chunk, and the next chunk starts without overlap rather than exceed size
#[test]
fn line_endings_empty_sections_and_overlap() {
    assert_eq!(contents("# A\r\none two\r\n\r\nthree\rfour", 40, 0), ["one two\n\nthree\nfour"]);
    assert_eq!(contents("", 40, 0), Vec::<String>::new());
    assert_eq!(contents("# Title\n\n## Empty\n", 40, 0), Vec::<String>::new());
    // "cc" would repeat, but "cc dddddddd" is longer than 8: no overlap this time.
    assert_eq!(contents("aa bb cc dddddddd", 8, 3), ["aa bb cc", "dddddddd"]);
    assert_eq!(contents("aa bb cc dd", 8, 3), ["aa bb cc", "cc dd"]);
}

/// given a size that is not a positive integer or an overlap that is negative, fractional or not
/// below size, when the document is chunked, then LugosConfigError is thrown
///
/// Negative and fractional values do not type-check (`usize`, divergence D-10), nor does a
/// missing `overlap`.
#[test]
fn invalid_options_are_refused() {
    for (size, overlap) in [(0, 0), (10, 10), (10, 11)] {
        let error = chunk_markdown("Some text.", ChunkOptions { size, overlap }).expect_err("bad");
        assert_eq!(error.code, ErrorCode::ConfigInvalid, "{size} {overlap}");
    }
}
