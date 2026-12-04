# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""Agreement between a judge and humans (ADR 0014, sections 5 and 7).

The reference checks it in FR-EVL10's test, with a judge scorer's label check that comes with
the judges (T20c2); this file carries the agreement part, with the same values.
"""

from lugos.core import LugosConfigError
from lugos.evals import Agreement, LabelPair, agreement
from lugos.testing import OfflineTestCase


class AgreementTest(OfflineTestCase):
    """Percent agreement and Cohen's kappa."""

    def test_agreement(self) -> None:
        """given label pairs forming the 2x2 table of ADR 0014, then pairs with p_e = 1, then a
        duplicate id, when agreement runs, then percent agreement and kappa equal 0.7 and 0.4,
        kappa is None when p_e = 1, and a duplicate id raises
        """
        cells = [("yes", "yes", 20), ("yes", "no", 5), ("no", "yes", 10), ("no", "no", 15)]
        pairs = [
            LabelPair(id=f"{judge}-{human}-{index}", judge=judge, human=human)
            for judge, human, count in cells
            for index in range(count)
        ]

        result = agreement(pairs)

        self.assertAlmostEqual(result.agreement, 0.7, places=12)
        assert result.kappa is not None
        self.assertAlmostEqual(result.kappa, 0.4, places=12)
        same = [LabelPair(id=id, judge="yes", human="yes") for id in ("a", "b")]
        self.assertEqual(agreement(same), Agreement(agreement=1, kappa=None))
        for wrong in (
            [
                LabelPair(id="a", judge="yes", human="yes"),
                LabelPair(id="a", judge="no", human="yes"),
            ],
            [],
        ):
            with self.subTest(pairs=len(wrong)), self.assertRaises(LugosConfigError):
                agreement(wrong)
