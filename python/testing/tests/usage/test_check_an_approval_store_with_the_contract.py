# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/testing/test/usage/check-an-approval-store-with-the-contract.test.ts
"""Task: check the approval store your application writes with approval_store_contract.

`make_store()` returns a fresh, empty store. The reference in-memory store ships with lugos.hitl
and runs this contract there (FR-H7); here an application's own store, written in the tests
(`MapApprovalStore`), passes it, and stores that break one rule each fail the case that names it:
compare-and-set (FR-H7), the request's `effect` and `request_reason` (FR-H8), `elicitation`,
`content` and `action` (FR-ASK4), `outcome_unknown` (FR-DU3).
"""

import re
from collections.abc import Callable, Sequence

from lugos.core import ApprovalStore
from lugos.testing import ContractCase, OfflineAsyncTestCase, approval_store_contract

from ..support.approval_stores import Dropping, MapApprovalStore, Reclaiming, VersionBlind


async def failing(cases: Sequence[ContractCase]) -> list[str]:
    """Run every case and return the names of those that raised."""
    failed: list[str] = []
    for case in cases:
        try:
            await case.run()
        except AssertionError:
            failed.append(case.name)
    return failed


def matching(pattern: str, names: Sequence[str]) -> list[str]:
    """Return the names that match `pattern` from their start."""
    return [name for name in names if re.match(pattern, name)]


class ApplicationApprovalStoreTest(OfflineAsyncTestCase):
    """given an application approval store, when each contract case is registered as a test, then
    each passes
    """

    async def run_case(self, name: str) -> None:
        """Run the case named `name` against the application's store."""
        cases = {case.name: case for case in approval_store_contract(MapApprovalStore)}
        await cases[name].run()

    async def test_all(self) -> None:
        """it(name, run)"""
        for case in approval_store_contract(MapApprovalStore):
            with self.subTest(case.name):
                await case.run()

    async def test_put(self) -> None:
        """put: stores a new record, and returns conflict with the stored record for an existing
        requestId, without overwriting it
        """
        await self.run_case(
            "put: stores a new record, and returns conflict with the stored record for an existing"
            " requestId, without overwriting it"
        )

    async def test_effect_and_reason(self) -> None:
        """put: keeps the effect and the requestReason, through answer and every read, apart from
        the answer reason
        """
        await self.run_case(
            "put: keeps the effect and the requestReason, through answer and every read, apart"
            " from the answer reason"
        )

    async def test_elicitation(self) -> None:
        """answer: keeps the elicitation, and the content and action of the answer, through put,
        answer and every read
        """
        await self.run_case(
            "answer: keeps the elicitation, and the content and action of the answer, through put,"
            " answer and every read"
        )

    async def test_outcome_unknown(self) -> None:
        """put: keeps outcomeUnknown, through answer and every read"""
        await self.run_case("put: keeps outcomeUnknown, through answer and every read")

    async def test_answer(self) -> None:
        """answer: with the current version, applies the update and increments the version"""
        await self.run_case(
            "answer: with the current version, applies the update and increments the version"
        )

    async def test_answer_compare_and_set(self) -> None:
        """answer: compare-and-set: a stale version returns conflict with the stored record and
        changes nothing
        """
        await self.run_case(
            "answer: compare-and-set: a stale version returns conflict with the stored record and"
            " changes nothing"
        )

    async def test_answer_unknown(self) -> None:
        """answer: an unknown requestId returns missing"""
        await self.run_case("answer: an unknown requestId returns missing")

    async def test_save_run(self) -> None:
        """saveRun: loadRun returns the latest state, unclaimed, with a new version on each save"""
        await self.run_case(
            "saveRun: loadRun returns the latest state, unclaimed, with a new version on each save"
        )

    async def test_second_claim(self) -> None:
        """claimRun: a second claimRun on the same version returns conflict, and an unknown run
        returns missing
        """
        await self.run_case(
            "claimRun: a second claimRun on the same version returns conflict, and an unknown run"
            " returns missing"
        )

    async def test_claim_compare_and_set(self) -> None:
        """claimRun: compare-and-set: a stale version returns conflict, and the current version
        claims the run
        """
        await self.run_case(
            "claimRun: compare-and-set: a stale version returns conflict, and the current version"
            " claims the run"
        )

    async def test_pending_for(self) -> None:
        """pendingFor: lists pending records by createdAt, for one assignee or all, expired or
        not
        """
        await self.run_case(
            "pendingFor: lists pending records by createdAt, for one assignee or all, expired or"
            " not"
        )

    async def test_for_run(self) -> None:
        """forRun: lists every record of the run, and only those"""
        await self.run_case("forRun: lists every record of the run, and only those")


class CheckAnApprovalStoreTest(OfflineAsyncTestCase):
    """Check an approval store with the contract."""

    async def test_version_blind(self) -> None:
        """given approvalStoreContract, when it runs against the store and a broken store that
        ignores version, then the store passes every case, including the conflict on put of an
        existing id and a second claimRun on the same version, and the broken store fails exactly
        the compare-and-set cases
        """
        names = [case.name for case in approval_store_contract(MapApprovalStore)]
        self.assertEqual(len(matching(r"put: .*existing requestId", names)), 1)
        self.assertEqual(len(matching("claimRun: a second claimRun on the same version", names)), 1)
        self.assertEqual(await failing(approval_store_contract(MapApprovalStore)), [])
        compare_and_set = [name for name in names if "compare-and-set" in name]
        self.assertEqual(len(compare_and_set), 2)
        self.assertEqual(await failing(approval_store_contract(VersionBlind)), compare_and_set)

    async def test_reclaiming(self) -> None:
        """given a store that lets a claimed run be claimed again on the same version, when the
        contract runs, then the second-claim case fails, so two resumes cannot both continue one
        run
        """
        failed = await failing(approval_store_contract(Reclaiming))
        self.assertEqual(len(failed), 1)
        self.assertRegex(
            failed[0], "^claimRun: a second claimRun on the same version returns conflict"
        )

    async def test_dropping_effect_or_reason(self) -> None:
        """given stores that drop effect or requestReason, when the contract runs, then each fails
        the case that keeps both fields
        """
        kept = "^put: keeps the effect and the requestReason"

        def dropping(field: str) -> Callable[[], ApprovalStore]:
            return lambda: Dropping(field, on_answer=False)

        failed = await failing(approval_store_contract(dropping("request_reason")))
        self.assertEqual(len(failed), 1)
        self.assertRegex(failed[0], kept)
        without_effect = await failing(approval_store_contract(dropping("effect")))
        self.assertEqual(len(matching(kept, without_effect)), 1)

    async def test_dropping_elicitation_content_or_action(self) -> None:
        """given stores that drop elicitation, content or action, when the contract runs, then each
        fails the case that keeps the three fields
        """
        kept = "^answer: keeps the elicitation, and the content and action of the answer"
        for field in ("elicitation", "content", "action"):
            with self.subTest(field):
                failed = await failing(approval_store_contract(lambda f=field: Dropping(f)))
                self.assertEqual(len(matching(kept, failed)), 1)

    async def test_dropping_outcome_unknown(self) -> None:
        """given a store that drops outcomeUnknown, when the contract runs, then it fails only the
        case that keeps it
        """
        failed = await failing(
            approval_store_contract(lambda: Dropping("outcome_unknown", on_answer=False))
        )
        self.assertEqual(len(failed), 1)
        self.assertRegex(failed[0], "^put: keeps outcomeUnknown")
