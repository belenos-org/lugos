# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""`json_text` writes what the reference's `JSON.stringify` writes (FR-FU19, ADR 0020 §11).

The expected texts come from `conformance/fixtures/jcs.json` and from `JSON.stringify` run in the
reference's runtime (Bun), never from the code under test.
"""

import json
from pathlib import Path

from lugos.core import JsonValue, json_text
from lugos.testing import OfflineTestCase

FIXTURES = Path(__file__).resolve().parents[4] / "conformance" / "fixtures"


def _has_object(value: JsonValue) -> bool:
    """Whether `value` holds an object, whose canonical key order is not `JSON.stringify`'s."""
    if isinstance(value, list):
        return any(_has_object(item) for item in value)
    return isinstance(value, dict)


# Each text was written by JSON.stringify in Bun; an integer is the value JSON.parse reads from
# its digits, so it is written as the double that parse holds.
STRINGIFIED: list[tuple[JsonValue, str]] = [
    (1.0, "1"),
    (-2.5, "-2.5"),
    (1e16, "10000000000000000"),
    (1e21, "1e+21"),
    (-1e21, "-1e+21"),
    (10**21 + 1, "1e+21"),
    (1e-7, "1e-7"),
    (1.5e-7, "1.5e-7"),
    (0.000001, "0.000001"),
    (0.1 + 0.2, "0.30000000000000004"),
    (2**53 + 1, "9007199254740992"),
    (2**53 + 2, "9007199254740994"),
    (2**60, "1152921504606847000"),
    (-(2**60), "-1152921504606847000"),
    (10**400, "null"),
    (float("inf"), "null"),
    (float("nan"), "null"),
    (-0.0, "0"),
    (5e-324, "5e-324"),
    ("x\ud800y\udfff", '"x\\ud800y\\udfff"'),
    ('\u00e9\n\t\u001f\u007f\u2028/"\\', '"\u00e9\\n\\t\\u001f\u007f\u2028/\\"\\\\"'),
    (
        {"b": 1, "10": 2, "a": 3, "2": 4, "01": 5, "4294967295": 6, "4294967294": 7},
        '{"2":4,"10":2,"4294967294":7,"b":1,"a":3,"01":5,"4294967295":6}',
    ),
    ([True, None, [], {}], "[true,null,[],{}]"),
    (
        {"n": 1.0, "big": 1e16, "small": 1e-7, "i": 2**60},
        '{"n":1,"big":10000000000000000,"small":1e-7,"i":1152921504606847000}',
    ),
]


class JsonTextTest(OfflineTestCase):
    """The JSON text of a value is the reference's, byte for byte."""

    def test_jcs_cases(self) -> None:
        """FR-FU19: given every case of conformance/fixtures/jcs.json that holds no object (its
        numbers, strings and arrays, where RFC 8785 text is JSON.stringify's), when json_text
        writes its input, then the text equals the case's canonical text
        """
        cases = json.loads((FIXTURES / "jcs.json").read_text("utf-8"))["cases"]
        kept = [case for case in cases if not _has_object(json.loads(case["input"]))]
        self.assertGreaterEqual(len(kept), 13)
        for case in kept:
            with self.subTest(case["name"]):
                self.assertEqual(json_text(json.loads(case["input"])), case["canonical"])

    def test_stringify_texts(self) -> None:
        """FR-FU19: given integral doubles, 1e21, 1e-7, 2**60, lone surrogates, escapes and
        objects with array-index keys, when json_text writes them, then each text equals the one
        JSON.stringify writes in Bun
        """
        for value, text in STRINGIFIED:
            with self.subTest(text=text):
                self.assertEqual(json_text(value), text)
