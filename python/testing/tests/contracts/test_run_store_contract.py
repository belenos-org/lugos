# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/testing/test/contracts/run-store-contract.test.ts
"""run_store_contract passes against a store written in the tests and fails at least one case
against each planted store.
"""

from collections.abc import Sequence

from lugos.testing import ContractCase, OfflineAsyncTestCase, run_store_contract

from ..support.stores import PLANTED_RUN_STORES, MapRunStore


async def outcomes(cases: Sequence[ContractCase]) -> dict[str, bool]:
    """Each case's name, and whether it passed."""
    passed: dict[str, bool] = {}
    for case in cases:
        try:
            await case.run()
            passed[case.name] = True
        except AssertionError:
            passed[case.name] = False
    return passed


class RunStoreContractTest(OfflineAsyncTestCase):
    """run_store_contract."""

    async def test_reference_and_planted_stores(self) -> None:
        """FR-RS1: given runStoreContract, when it runs against a reference store written in the
        test, and against planted stores: one whose `create` overwrites; one whose `acquire`
        ignores a live lease, ignores a stale version, acquires an `ended` run or does not
        increment the version; one whose `write` ignores fencing after a takeover or changes an
        `ended` record; one that appends a journal entry instead of replacing it by key; one that
        drops an entry's outcome or `attempt`; one that reads, modifies and writes the whole
        record, so that one of two concurrent writes is lost, then the reference store passes
        every case, including two `write`s of distinct entries run with `Promise.all` and
        records equal after a JSON round trip; each planted store fails at least one case
        """
        reference = await outcomes(run_store_contract(MapRunStore))
        self.assertTrue(
            any("concurrent writes" in name and "both persist" in name for name in reference)
        )
        self.assertTrue(any("JSON round trip" in name for name in reference))
        self.assertEqual([name for name, passed in reference.items() if not passed], [])

        self.assertEqual(len(PLANTED_RUN_STORES), 11)
        for plant, make_store in PLANTED_RUN_STORES.items():
            with self.subTest(plant):
                failed = [
                    name
                    for name, passed in (await outcomes(run_store_contract(make_store))).items()
                    if not passed
                ]
                self.assertGreater(len(failed), 0)
