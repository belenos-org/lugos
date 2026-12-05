# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/rag/test/usage/chunk-a-markdown-document.test.ts
"""Task: cut a Markdown document into chunks before embedding it.

`index_documents` calls `chunk_markdown` for you; call it yourself to preview the chunks of a
document and pick `size` and `overlap`. Sizes count Unicode code points.
"""

import json

from lugos.core import LugosConfigError
from lugos.rag import Chunk, ChunkOptions, chunk_markdown
from lugos.testing import OfflineTestCase


def contents(markdown: str, size: int, overlap: int = 0) -> list[str]:
    """Return the contents of the chunks of `markdown`."""
    return [
        chunk.content
        for chunk in chunk_markdown(markdown, ChunkOptions(size=size, overlap=overlap))
    ]


class ChunkAMarkdownDocumentTest(OfflineTestCase):
    """Chunk a Markdown document."""

    def test_article(self) -> None:
        """FR-R4: given a Markdown article with a preamble, sibling sections, a long code block
        and a long word, when chunked with size 40 and overlap 12, then other chunks fit 40 code
        points, overlap at most 12 on word boundaries, carry their headings and repeat, and an
        overlap equal to size throws
        """
        article = "\n".join(
            [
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
        )
        options = ChunkOptions(size=40, overlap=12)

        chunks = chunk_markdown(article, options)

        causes = ("Tides", "Causes")
        effects = ("Tides", "Effects")
        self.assertEqual(
            list(chunks),
            [
                Chunk(content="Tides rise and fall twice a day.", heading_path=()),
                Chunk(content="The Moon pulls the near side of the sea,", heading_path=causes),
                # The next chunk starts with the last words of the previous one: "of the sea," (11).
                Chunk(content="of the sea, and the far side lags behind", heading_path=causes),
                Chunk(content="lags behind it.", heading_path=causes),
                Chunk(
                    content="```ts\n# not a heading: a comment in a code block\n"
                    "const hours = 12.42\n```",
                    heading_path=causes,
                ),
                Chunk(content="Harbours plan around high water.", heading_path=effects),
                Chunk(
                    content="Pneumonoultramicroscopicsilicovolcanoconiosis", heading_path=effects
                ),
                Chunk(content="is a long word.", heading_path=effects),
            ],
        )
        self.assertEqual(chunk_markdown(article, options), chunks)

        with self.assertRaises(LugosConfigError):
            chunk_markdown(article, ChunkOptions(size=40, overlap=40))

    def test_boundaries(self) -> None:
        """given sections longer than size, when they are chunked, then a cut falls on a
        paragraph break first, then on a line break, then between words, and a character outside
        the BMP, such as an emoji, counts once
        """
        # The paragraph break comes first, although the first line would fit with "cc dd".
        self.assertEqual(contents("aa bb\n\ncc dd\nee ff gg", 16), ["aa bb", "cc dd\nee ff gg"])
        # No paragraph break: the line break, then a space.
        self.assertEqual(contents("aa bb\ncc dd ee ff gg", 12), ["aa bb", "cc dd ee ff", "gg"])
        # Six code points fit in a chunk of size 6, though they take eleven UTF-16 units.
        self.assertEqual(contents("🎭🎭🎭 🎭🎭", 6), ["🎭🎭🎭 🎭🎭"])
        self.assertEqual(contents("🎭🎭🎭 🎭🎭", 5), ["🎭🎭🎭", "🎭🎭"])

    def test_headings_and_fences(self) -> None:
        """given headings of several levels, closing hashes, a title ending in #, fences of
        backticks and tildes and an unclosed fence, when the document is chunked, then a heading
        replaces those of its level and deeper, a heading line inside a fence is code, a fence
        closes only on a line holding a long enough run of its own character alone, and an
        unclosed fence runs to the end
        """
        markdown = "# A\n### C ###\nc\n## B\nb\n## C#\nsharp\n# D\nd"
        self.assertEqual(
            list(chunk_markdown(markdown, ChunkOptions(size=10, overlap=0))),
            [
                Chunk(content="c", heading_path=("A", "C")),  # " ###" closes the heading
                Chunk(content="b", heading_path=("A", "B")),  # B replaces C, which is deeper
                Chunk(content="sharp", heading_path=("A", "C#")),  # "#" without a space is text
                Chunk(content="d", heading_path=("D",)),
            ],
        )

        # `#tag` lacks the space and seven hashes are too many: neither is a heading.
        self.assertEqual(
            list(chunk_markdown("#tag\n####### seven", ChunkOptions(size=40, overlap=0))),
            [Chunk(content="#tag\n####### seven", heading_path=())],
        )

        # A four-backtick fence is not closed by three backticks or by tildes.
        fence = "````md\n# not a heading\n```\n~~~~\n````"
        self.assertEqual(
            list(chunk_markdown(f"# Real\n{fence}\nafter", ChunkOptions(size=100, overlap=0))),
            [Chunk(content=f"{fence}\nafter", heading_path=("Real",))],
        )
        # A fence closes only on a line holding its marker alone: "```python" inside it is code.
        nested = "```md\n```python\n# a comment\n```"
        self.assertEqual(
            list(chunk_markdown(f"# Real\n{nested}\nafter", ChunkOptions(size=100, overlap=0))),
            [Chunk(content=f"{nested}\nafter", heading_path=("Real",))],
        )

        # A fence left open swallows the rest of the document, headings included.
        self.assertEqual(
            contents("before\n~~~\ncode\n# still code\n\n", 10),
            ["before", "~~~\ncode\n# still code"],
        )

    def test_line_endings_and_empty_sections(self) -> None:
        """given CR or CRLF line endings, an empty document, headings without text, and a word
        that would not fit after the overlap, when the document is chunked, then line endings read
        as LF, empty sections give no chunk, and the next chunk starts without overlap rather than
        exceed size
        """
        self.assertEqual(
            contents("# A\r\none two\r\n\r\nthree\rfour", 40), ["one two\n\nthree\nfour"]
        )
        self.assertEqual(contents("", 40), [])
        self.assertEqual(contents("# Title\n\n## Empty\n", 40), [])
        # "cc" would repeat, but "cc dddddddd" is longer than 8: no overlap this time.
        self.assertEqual(contents("aa bb cc dddddddd", 8, 3), ["aa bb cc", "dddddddd"])
        self.assertEqual(contents("aa bb cc dd", 8, 3), ["aa bb cc", "cc dd"])

    def test_invalid_options(self) -> None:
        """given a size that is not a positive integer or an overlap that is negative, fractional
        or not below size, when the document is chunked, then LugosConfigError is thrown
        """
        for size, overlap in [
            (0, 0),
            (json.loads("1.5"), 0),
            (10, -1),
            (10, json.loads("0.5")),
            (10, 10),
        ]:
            with self.subTest(size=size, overlap=overlap), self.assertRaises(LugosConfigError):
                chunk_markdown("Some text.", ChunkOptions(size=size, overlap=overlap))
        # The overlap has no default; pass 0 for none. A type checker refuses it, and so does the
        # dataclass at run time.
        with self.assertRaises(TypeError):
            ChunkOptions(**json.loads('{"size": 10}'))
