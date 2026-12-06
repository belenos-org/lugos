# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""The reference's text forms: JSON as `JSON.stringify` writes it, `toFixed`, and reading JSON.

Expected values are ECMAScript's (ECMA-262: Number::toString, `toFixed`, the order of an
object's own keys) and the reference's JSON forms; a form the reference does not write raises
`LugosError` `wire_invalid` (divergence D-2).
"""

from lugos.core import JsonValue, LugosError, Usage
from lugos.evals import (
    EvalCase,
    Expected,
    NotScored,
    RunCase,
    Scored,
    TrajectoryEntry,
    format_cases,
    read_cases,
    report_from_json,
)
from lugos.evals._domain.json import json_text
from lugos.evals._domain.markdown import fixed
from lugos.evals._domain.report import score_from_json, score_to_json
from lugos.testing import OfflineTestCase


class JsonTextTest(OfflineTestCase):
    """The text is the reference's, byte for byte."""

    def test_numbers_and_keys(self) -> None:
        """given numbers (integers past 2**53 included, rounded to a double as JSON.parse holds
        them), strings and objects whose keys are array indexes, when json_text writes them, then
        the text is what JSON.stringify writes
        """
        cases: list[tuple[JsonValue, str]] = [
            (1.0, "1"),
            (-2.5, "-2.5"),
            (0.1 + 0.2, "0.30000000000000004"),
            (1e21, "1e+21"),
            (10**21, "1e+21"),
            (10**21 + 1, "1e+21"),
            (2**53 + 1, "9007199254740992"),
            (-(2**60), "-1152921504606847000"),
            (10**400, "null"),
            (1.5e-7, "1.5e-7"),
            (0.000001, "0.000001"),
            (-0.0, "0"),
            (float("nan"), "null"),
            ("\ud800é\n", '"\\ud800é\\n"'),
            ({"b": 1, "10": 2, "a": 3, "2": 4, "01": 5}, '{"2":4,"10":2,"b":1,"a":3,"01":5}'),
            ([True, None, []], "[true,null,[]]"),
        ]
        for value, text in cases:
            with self.subTest(text=text):
                self.assertEqual(json_text(value), text)

    def test_to_fixed(self) -> None:
        """given exact ties and negative values, when fixed writes them, then the digits are
        those of toFixed: a tie rounds away from zero, and -0 has no sign
        """
        cases = [
            (0.0625, 3, "0.063"),
            (1 / 3, 3, "0.333"),
            (-0.0, 3, "0.000"),
            (-2.5 / 9, 3, "-0.278"),
        ]
        for value, digits, text in cases:
            with self.subTest(text=text):
                self.assertEqual(fixed(value, digits), text)

    def test_case_forms(self) -> None:
        """given a case of an application's own class, a read case changed after reading and a
        field that is not JSON, when format_cases writes them, then the members follow the
        reference's order, a read line keeps its own, and the field is refused
        """
        recorded = RunCase(id="r", input="Hi?", expected=Expected(output=None))
        self.assertEqual(
            format_cases([recorded]), '{"id":"r","input":"Hi?","expected":{"output":null}}\n'
        )
        [read] = read_cases('{"note":1,"id":"a","expected":{"output":2,"extra":3}}')
        self.assertEqual(
            format_cases([read]), '{"note":1,"id":"a","expected":{"output":2,"extra":3}}\n'
        )
        changed = EvalCase(id="b", should_abstain=True, expected=Expected(trajectory=()))
        self.assertEqual(
            format_cases(
                [
                    type(read)(
                        id="b", should_abstain=True, expected=changed.expected, fields=read.fields
                    )
                ]
            ),
            '{"note":1,"id":"b","expected":{"trajectory":[]},"shouldAbstain":true}\n',
        )
        raw = Expected(trajectory=(TrajectoryEntry(name="t", raw="x"),))
        self.assertEqual(
            format_cases([EvalCase(id="c", expected=raw)]),
            '{"id":"c","expected":{"trajectory":[{"name":"t","raw":"x"}]}}\n',
        )

    def test_score_forms(self) -> None:
        """given scores with their judge fields, when they are written and read back, then they
        are unchanged, and a form the reference does not write raises wire_invalid
        """
        usage = Usage(input_tokens=3, output_tokens=1)
        for result in (
            Scored(score=0.5, explanation="why", label="good", usage=usage),
            NotScored(not_scored="no", code="judge_failed", label="bad"),
        ):
            with self.subTest(result=result):
                self.assertEqual(score_from_json(score_to_json(result)), result)
        wrong: list[JsonValue] = [
            [],
            {"score": "1"},
            {"notScored": "no", "code": "other"},
            {"notScored": 1},
        ]
        for value in wrong:
            with self.subTest(value=value), self.assertRaises(LugosError) as raised:
                score_from_json(value)
            self.assertEqual(raised.exception.code, "wire_invalid")
        bad_reports: list[JsonValue] = [
            {"cases": 1.5, "scorers": {}, "results": []},
            {
                "cases": 1,
                "scorers": {"a": {"mean": "x", "scored": 0, "notScored": 0}},
                "results": [],
            },
            {"cases": 1, "scorers": {}, "results": {}},
            {
                "cases": 1,
                "scorers": {},
                "results": [{"caseId": "a", "scores": {}, "stats": {"q": {}}}],
            },
            {"cases": 1, "scorers": {}, "results": [], "suite": {"q": {"wilson": [1]}}},
        ]
        for value in bad_reports:
            with self.subTest(report=value), self.assertRaises(LugosError) as raised:
                report_from_json(value)
            self.assertEqual(raised.exception.code, "wire_invalid")
