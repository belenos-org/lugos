# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""`regex_match` reads patterns in the dialect of Python's `re` (divergence D-24).

In the subset common to `re` and ECMAScript, a pattern matches alike, a `{` that opens no
repetition included; outside it the two differ. These cases pin the differences D-24 lists.
"""

from collections.abc import Iterator

from lugos.core import AgentEvent, RunFinished, RunStarted
from lugos.evals import EvalCase, Expected, NotScored, Scored, regex_match, run_golden_set
from lugos.testing import OfflineAsyncTestCase


async def scores(pattern: str, output: str) -> object:
    """Return the regexMatch result of `output` against `pattern`, through a golden set."""

    def recorded(case: EvalCase, trial: int) -> Iterator[AgentEvent]:
        yield RunStarted(run_id="run-1", agent="a")
        yield RunFinished(stop_reason="end", output=output)

    report = await run_golden_set(
        cases=[EvalCase(id="q", expected=Expected(output=pattern))],
        run=recorded,
        scorers=[regex_match()],
    )
    return report.results[0].scores["regexMatch"]


class RegexDialectTest(OfflineAsyncTestCase):
    """The dialect of `re`, against ECMAScript's."""

    async def test_common_subset(self) -> None:
        """given patterns of the subset common to re and ECMAScript, when regexMatch scores
        them, then they score as the reference scores them, a brace that opens no repetition
        read literally
        """
        self.assertEqual(await scores('{"at":1}', 'x{"at":1}'), Scored(score=1))
        self.assertEqual(await scores('{"at":1}', '{"at":2}'), Scored(score=0))
        self.assertEqual(await scores(r"^Within \d+ days\.$", "Within 14 days."), Scored(score=1))

    async def test_outside_the_subset(self) -> None:
        """given patterns outside the common subset, when regexMatch scores them, then re's
        reading holds: Unicode digits, $ before a final newline, and a named group of
        ECMAScript's syntax not scored with scorer_failed
        """
        # ECMAScript's \d is ASCII only: it scores 0 where re scores 1.
        self.assertEqual(await scores(r"^\d$", "٣"), Scored(score=1))
        # ECMAScript's $ ends the text only: it scores 0 where re scores 1.
        self.assertEqual(await scores(r"days$", "14 days\n"), Scored(score=1))
        refused = await scores(r"(?<day>\d+)", "14")
        self.assertIsInstance(refused, NotScored)
        self.assertEqual(getattr(refused, "code", None), "scorer_failed")
