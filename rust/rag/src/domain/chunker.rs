// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! The Markdown chunker (ADR 0004, section 3): sections start at ATX headings outside fenced
//! code; a section is cut on paragraph, line and word boundaries into chunks of at most `size`
//! code points, consecutive chunks overlapping by at most `overlap`. A fenced block is never
//! split, and a fenced block or a word longer than `size` is one chunk on its own. White space is
//! ECMAScript's (`\s`, `trim`), so that every implementation cuts a text alike.

use lugos_core::LugosError;

/// Sizes in Unicode code points; `overlap` is below `size`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ChunkOptions {
    /// The most code points of a chunk; positive.
    pub size: usize,
    /// The most code points two consecutive chunks share; below `size`.
    pub overlap: usize,
}

/// A piece of a document, with the titles of the headings it sits under, outermost first.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Chunk {
    /// The chunk's text.
    pub content: String,
    /// The titles of its headings, outermost first.
    pub heading_path: Vec<String>,
}

/// A `config_invalid` error unless `size` is positive and `overlap` below it.
pub(crate) fn check_chunk_options(options: ChunkOptions) -> Result<(), LugosError> {
    let ChunkOptions { size, overlap } = options;
    if size < 1 {
        return Err(LugosError::config(format!(
            "chunk size must be a positive integer and overlap a non-negative integer, not {size} and {overlap}"
        )));
    }
    if overlap >= size {
        return Err(LugosError::config(format!(
            "chunk overlap ({overlap}) must be smaller than size ({size})"
        )));
    }
    Ok(())
}

/// ECMAScript's white space and line terminators, which `\s` and `trim` remove.
fn is_space(c: char) -> bool {
    c == '\u{feff}' || (c != '\u{85}' && c.is_whitespace())
}

fn trim(text: &str) -> &str {
    text.trim_matches(is_space)
}

/// An unbreakable run of a section's text, a word or a fenced block, as byte offsets.
#[derive(Debug, Clone, Copy)]
struct Piece {
    start: usize,
    end: usize,
}

#[derive(Debug, Default)]
struct Section {
    heading_path: Vec<String>,
    text: String,
    pieces: Vec<Piece>,
}

/// The level and title of an ATX heading line: ` {0,3}(#{1,6})(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$`,
/// where `.` is any character but a line terminator.
fn heading(line: &str) -> Option<(usize, String)> {
    let indent = line.len() - line.trim_start_matches(' ').len();
    let rest = line.get(indent..).filter(|_| indent <= 3)?;
    let level = rest.len() - rest.trim_start_matches('#').len();
    let rest = &rest[level..];
    let blank = |c: char| c == ' ' || c == '\t';
    if !(1..=6).contains(&level) || rest.contains(['\u{2028}', '\u{2029}']) {
        return None;
    }
    let text = rest.trim_start_matches(blank);
    if text.len() == rest.len() && !rest.is_empty() {
        return None;
    }
    // The shortest title after which only `[ \t]+#+` and `[ \t]*` remain.
    let closes = |tail: &str| {
        let tail = tail.trim_end_matches(blank);
        let hashes = tail.trim_end_matches('#');
        tail.is_empty()
            || (hashes.len() < tail.len()
                && hashes.ends_with(blank)
                && hashes.trim_matches(blank).is_empty())
    };
    let end =
        text.char_indices().map(|(at, _)| at).chain([text.len()]).find(|&at| closes(&text[at..]));
    Some((level, trim(&text[..end.unwrap_or(text.len())]).to_owned()))
}

/// The indent and the marker of a fence line: ` {0,3}` then three or more backticks or tildes.
fn fence(line: &str) -> Option<(usize, &str)> {
    let indent = line.len() - line.trim_start_matches(' ').len();
    let rest = line.get(indent..).filter(|_| indent <= 3)?;
    let mark = rest.chars().next().filter(|c| *c == '`' || *c == '~')?;
    let marker = &rest[..rest.len() - rest.trim_start_matches(mark).len()];
    (marker.len() >= 3).then_some((indent, marker))
}

fn lines(markdown: &str) -> Vec<&str> {
    let mut lines = Vec::new();
    let mut start = 0;
    let bytes = markdown.as_bytes();
    let mut at = 0;
    while at < bytes.len() {
        match bytes[at] {
            b'\n' => {
                lines.push(&markdown[start..at]);
                start = at + 1;
            }
            b'\r' => {
                lines.push(&markdown[start..at]);
                if bytes.get(at + 1) == Some(&b'\n') {
                    at += 1;
                }
                start = at + 1;
            }
            _ => {}
        }
        at += 1;
    }
    lines.push(&markdown[start..]);
    lines
}

fn sections(markdown: &str) -> Vec<Section> {
    let mut done = Vec::new();
    let mut headings: Vec<(usize, String)> = Vec::new();
    let mut section = Section::default();
    let mut open: Option<(char, usize, usize)> = None; // the fence's character, length and start
    for line in lines(markdown) {
        let base = section.text.len();
        section.text.push_str(line);
        section.text.push('\n');
        if let Some((mark, length, start)) = open {
            let closes = fence(line).is_some_and(|(_, close)| {
                close.starts_with(mark) && close.len() >= length && trim(line) == close
            });
            if closes {
                let end = base + line.trim_end_matches(is_space).len();
                section.pieces.push(Piece { start, end });
                open = None;
            }
            continue;
        }
        if let Some((level, title)) = heading(line) {
            while headings.last().is_some_and(|(at, _)| *at >= level) {
                headings.pop();
            }
            headings.push((level, title));
            let heading_path = headings.iter().map(|(_, title)| title.clone()).collect();
            done.push(std::mem::replace(
                &mut section,
                Section { heading_path, ..Section::default() },
            ));
            continue;
        }
        if let Some((indent, marker)) = fence(line) {
            open = marker.chars().next().map(|mark| (mark, marker.len(), base + indent));
            continue;
        }
        let mut word: Option<usize> = None;
        for (at, c) in line.char_indices().chain([(line.len(), ' ')]) {
            match (word, is_space(c)) {
                (None, false) => word = Some(at),
                (Some(start), true) => {
                    section.pieces.push(Piece { start: base + start, end: base + at });
                    word = None;
                }
                _ => {}
            }
        }
    }
    if let Some((_, _, start)) = open {
        let end = section.text.trim_end_matches(is_space).len();
        section.pieces.push(Piece { start, end });
    }
    done.push(section);
    done
}

fn code_points(text: &str) -> usize {
    text.chars().count()
}

fn chunk_section(section: &Section, options: ChunkOptions, chunks: &mut Vec<Chunk>) {
    let Section { heading_path, text, pieces } = section;
    // Code point offsets of each piece's start and end, to measure spans without slicing.
    let (mut from, mut to) = (Vec::new(), Vec::new());
    let (mut position, mut at) = (0, 0);
    for piece in pieces {
        position += code_points(&text[at..piece.start]);
        from.push(position);
        position += code_points(&text[piece.start..piece.end]);
        to.push(position);
        at = piece.end;
    }
    let span = |first: usize, last: usize| to[last] - from[first];
    let gap = |after: usize| &text[pieces[after].end..pieces[after + 1].start];
    let mut first = 0;
    while first < pieces.len() {
        let mut last = first;
        while last + 1 < pieces.len() && span(first, last + 1) <= options.size {
            last += 1;
        }
        if last + 1 < pieces.len() {
            last = strongest_boundary(first, last, gap);
        }
        let content = text[pieces[first].start..pieces[last].end].to_owned();
        chunks.push(Chunk { content, heading_path: heading_path.clone() });
        if last + 1 == pieces.len() {
            break;
        }
        // Step back over the pieces the next chunk repeats, within `overlap` and leaving it room
        // for at least one new piece, and always past `first`.
        let mut next = last + 1;
        while next - 1 > first
            && span(next - 1, last) <= options.overlap
            && span(next - 1, last + 1) <= options.size
        {
            next -= 1;
        }
        first = next;
    }
}

/// The last piece in [first, last] followed by the strongest boundary: paragraph, line, word.
fn strongest_boundary<'a>(first: usize, last: usize, gap: impl Fn(usize) -> &'a str) -> usize {
    let (mut end, mut best) = (last, None);
    for candidate in (first..=last).rev() {
        let between = gap(candidate);
        let parts: Vec<&str> = between.split('\n').collect();
        let inner = parts.get(1..parts.len().saturating_sub(1)).unwrap_or_default();
        let paragraph = inner.iter().any(|line| line.chars().all(|c| c == ' ' || c == '\t'));
        let level = if paragraph { 2 } else { usize::from(between.contains('\n')) };
        if best.is_none_or(|best| level > best) {
            (best, end) = (Some(level), candidate);
        }
        if best == Some(2) {
            break;
        }
    }
    end
}

/// Cuts a Markdown document into chunks, in document order. The same text and options always
/// give the same chunks.
///
/// # Errors
///
/// A `config_invalid` error unless `size` is positive and `overlap` below it.
pub fn chunk_markdown(markdown: &str, options: ChunkOptions) -> Result<Vec<Chunk>, LugosError> {
    check_chunk_options(options)?;
    let mut chunks = Vec::new();
    for section in sections(markdown) {
        chunk_section(&section, options, &mut chunks);
    }
    Ok(chunks)
}
