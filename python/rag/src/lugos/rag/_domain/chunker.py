# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""The Markdown chunker (ADR 0004, section 3), as the reference's.

Sections start at ATX headings outside fenced code; a section is cut on paragraph, line and word
boundaries into chunks of at most `size` code points, consecutive chunks overlapping by at most
`overlap`. A fenced block is never split, and a fenced block or a word longer than `size` is one
chunk on its own. Offsets are code points, which is what Python indexes a string by.
"""

import re
from dataclasses import dataclass, field

from lugos.core import LugosConfigError

SPACES = (
    "\t\n\v\f\r \u00a0\u1680"
    + "".join(chr(code) for code in range(0x2000, 0x200B))
    + "\u2028\u2029\u202f\u205f\u3000\ufeff"
)
"""ECMAScript's white space and line terminators: what `\\s` matches and `trim` removes."""

_HEADING = re.compile(r"^ {0,3}(#{1,6})(?:[ \t]+([^\n\r\u2028\u2029]*?))?(?:[ \t]+#+)?[ \t]*\Z")
_FENCE = re.compile(r"^( {0,3})(`{3,}|~{3,})")
_WORD = re.compile(f"[^{re.escape(SPACES)}]+")
_PARAGRAPH = re.compile(r"\n[ \t]*\n")


@dataclass(frozen=True, slots=True, kw_only=True)
class ChunkOptions:
    """Sizes in Unicode code points; `overlap` is below `size`."""

    size: int
    overlap: int


@dataclass(frozen=True, slots=True, kw_only=True)
class Chunk:
    """A piece of a document, with the titles of the headings it sits under, outermost first."""

    content: str
    heading_path: tuple[str, ...]


def _whole(value: object, least: int) -> bool:
    return isinstance(value, int) and not isinstance(value, bool) and value >= least


def check_chunk_options(options: ChunkOptions) -> None:
    """Raise `LugosConfigError` unless `size` is a positive integer and `overlap` in [0, size)."""
    size, overlap = options.size, options.overlap
    if not _whole(size, 1) or not _whole(overlap, 0):
        raise LugosConfigError(
            "chunk size must be a positive integer and overlap a non-negative integer,"
            f" not {size} and {overlap}"
        )
    if overlap >= size:
        raise LugosConfigError(f"chunk overlap ({overlap}) must be smaller than size ({size})")


@dataclass(slots=True)
class _Section:
    heading_path: tuple[str, ...]
    text: str = ""
    pieces: list[tuple[int, int]] = field(default_factory=list[tuple[int, int]])
    """The unbreakable runs of the text, words and fenced blocks, as [start, end) offsets."""


def _sections(markdown: str) -> list[_Section]:
    done: list[_Section] = []
    headings: list[tuple[int, str]] = []
    section = _Section(heading_path=())
    fence: tuple[str, int] | None = None
    for line in re.split(r"\r\n?|\n", markdown):
        base = len(section.text)
        section.text += f"{line}\n"
        if fence is not None:
            opened = _FENCE.match(line)
            close = None if opened is None else opened[2]
            if (
                close is not None
                and close[0] == fence[0][0]
                and len(close) >= len(fence[0])
                and line.strip(SPACES) == close
            ):
                section.pieces.append((fence[1], base + len(line.rstrip(SPACES))))
                fence = None
            continue
        heading = _HEADING.match(line)
        if heading is not None:
            level = len(heading[1])
            while headings and headings[-1][0] >= level:
                headings.pop()
            headings.append((level, (heading[2] or "").strip(SPACES)))
            done.append(section)
            section = _Section(heading_path=tuple(title for _, title in headings))
            continue
        opened = _FENCE.match(line)
        if opened is not None:
            fence = (opened[2], base + len(opened[1]))
            continue
        words = _WORD.finditer(line)
        section.pieces.extend((base + word.start(), base + word.end()) for word in words)
    if fence is not None:
        section.pieces.append((fence[1], len(section.text.rstrip(SPACES))))
    done.append(section)
    return done


def _strongest_boundary(text: str, pieces: list[tuple[int, int]], first: int, last: int) -> int:
    """Return the last piece in [first, last] followed by the strongest boundary.

    A paragraph break is stronger than a line break, itself stronger than a space.
    """
    end, best = last, -1
    candidate = last
    while candidate >= first and best < 2:
        between = text[pieces[candidate][1] : pieces[candidate + 1][0]]
        level = 2 if _PARAGRAPH.search(between) else 1 if "\n" in between else 0
        if level > best:
            best, end = level, candidate
        candidate -= 1
    return end


def _chunk_section(section: _Section, options: ChunkOptions) -> list[Chunk]:
    text, pieces = section.text, section.pieces

    def span(first: int, last: int) -> int:
        return pieces[last][1] - pieces[first][0]

    chunks: list[Chunk] = []
    first = 0
    while first < len(pieces):
        last = first
        while last + 1 < len(pieces) and span(first, last + 1) <= options.size:
            last += 1
        if last + 1 < len(pieces):
            last = _strongest_boundary(text, pieces, first, last)
        content = text[pieces[first][0] : pieces[last][1]]
        chunks.append(Chunk(content=content, heading_path=section.heading_path))
        if last + 1 == len(pieces):
            break
        # Step back over the pieces the next chunk repeats, within `overlap` and leaving it room
        # for at least one new piece, and always past `first`.
        after = last + 1
        while (
            after - 1 > first
            and span(after - 1, last) <= options.overlap
            and span(after - 1, last + 1) <= options.size
        ):
            after -= 1
        first = after
    return chunks


def chunk_markdown(markdown: str, options: ChunkOptions) -> tuple[Chunk, ...]:
    """Cut a Markdown document into chunks, in document order.

    The same text and options always give the same chunks. Raises `LugosConfigError` for invalid
    options, such as `overlap >= size`.
    """
    check_chunk_options(options)
    return tuple(
        chunk for section in _sections(markdown) for chunk in _chunk_section(section, options)
    )
