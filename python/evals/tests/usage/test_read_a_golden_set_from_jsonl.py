# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/evals/test/usage/read-a-golden-set-from-jsonl.test.ts
"""Read a golden set from JSONL.

Task: read the cases of a golden set from a JSONL file versioned with the application. This file
shows what `read_cases` keeps, and the errors a hand-edited dataset meets.
"""

import re

from lugos.core import LugosConfigError
from lugos.evals import EvalCase, JsonCase, read_cases
from lugos.testing import OfflineTestCase


class ReadAGoldenSetFromJsonlTest(OfflineTestCase):
    """Read a golden set from JSONL."""

    def test_cases_in_file_order(self) -> None:
        """FR-EV1: given JSONL text with three cases, a blank line and a trailing newline; texts
        with a line that is not JSON, a line holding an array, a case without a string id, and a
        repeated id, when readCases reads each, then the first gives the three cases in file
        order; each other throws LugosConfigError naming the line number
        """
        # In an application: `text = Path("golden-set.jsonl").read_text("utf-8")`.
        text = "\n".join(
            [
                '{"id":"refund-delay","question":"When are refunds paid?","shouldAbstain":false,'
                '"tags":["billing"]}',
                '{"id":"office-cat","question":"Which colour is the office cat?"}',
                "",
                '{"id":"opening-hours","question":"When do you open?","shouldAbstain":true}',
                "",
            ]
        )

        cases = read_cases(text)

        # File order is kept, and every other field of a line travels with its case, in `fields`.
        self.assertEqual(
            [case.fields for case in cases],
            [
                {
                    "id": "refund-delay",
                    "question": "When are refunds paid?",
                    "shouldAbstain": False,
                    "tags": ["billing"],
                },
                {"id": "office-cat", "question": "Which colour is the office cat?"},
                {"id": "opening-hours", "question": "When do you open?", "shouldAbstain": True},
            ],
        )
        # `id` and `should_abstain` are typed; the other fields are JSON, for the caller to check.
        first: JsonCase = cases[0]
        self.assertIsInstance(first, EvalCase)
        self.assertEqual((first.id, first.should_abstain), ("refund-delay", False))
        self.assertIsNone(cases[1].should_abstain)
        question = first.fields.get("question")
        self.assertEqual(question if isinstance(question, str) else "", "When are refunds paid?")

        # Each mistake names its line, counted from 1, so the dataset can be fixed by hand.
        mistakes = [
            ('{"id":"q1"}\n{"id": "q2",\n', "line 2: not JSON"),
            ('{"id":"q1"}\n\n["q2"]\n', "line 3: not a JSON object"),
            ("null", "line 1: not a JSON object"),
            ('{"id":"q1"}\n{"id":2,"question":"two"}\n', "line 2: no string id"),
            ('{"id":"q1","shouldAbstain":"yes"}', "line 1: shouldAbstain is not a boolean"),
            ('{"id":"q1"}\n{"id":"q2"}\n\n{"id":"q1"}\n', "line 4: id q1 already on line 1"),
        ]
        for dataset, message in mistakes:
            with self.subTest(message=message):
                with self.assertRaisesRegex(LugosConfigError, re.escape(message)):
                    read_cases(dataset)

    def test_windows_line_ends(self) -> None:
        """given a file saved with Windows line ends and whitespace-only lines, when readCases
        reads it, then the cases come back without the blank lines
        """
        cases = read_cases('{"id":"q1"}\r\n   \r\n{"id":"q2"}')
        self.assertEqual([case.id for case in cases], ["q1", "q2"])
        self.assertEqual(read_cases(""), ())
