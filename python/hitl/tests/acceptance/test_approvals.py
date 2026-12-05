# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/hitl/test/acceptance/approvals.test.ts
"""The reference memory store against the shared ApprovalStore contract: FR-H7 and FR-DU3.

ADR 0004, section 4. FR-H1 to FR-H6 are carried by the usage tests in tests/usage/.
"""

import re

from lugos.hitl import memory_approval_store
from lugos.testing import OfflineAsyncTestCase, approval_store_contract

from ..support.contracts import DroppingStore, VersionBlindStore, failing


class MemoryApprovalStoreTest(OfflineAsyncTestCase):
    """memoryApprovalStore."""

    async def test_contract(self) -> None:
        """FR-H7: given approvalStoreContract, when it runs against memoryApprovalStore and a
        planted store that ignores version, then the first passes, including the conflict on put of
        an existing id and a second claimRun on the same version, and the planted store fails the
        compare-and-set cases
        """
        cases = approval_store_contract(memory_approval_store)
        names = [case.name for case in cases]
        self.assertTrue(any(re.match(r"put: .*existing requestId", name) for name in names))
        self.assertTrue(
            any(
                name.startswith("claimRun: a second claimRun on the same version") for name in names
            )
        )
        self.assertEqual(await failing(cases), [])
        compare_and_set = [name for name in names if "compare-and-set" in name]
        self.assertEqual(len(compare_and_set), 2)
        self.assertEqual(await failing(approval_store_contract(VersionBlindStore)), compare_and_set)

    async def test_outcome_unknown(self) -> None:
        """FR-DU3: given approvalStoreContract, when it runs against a planted store that drops
        outcomeUnknown, then the planted store fails the new case; memoryApprovalStore passes it
        """
        cases = approval_store_contract(memory_approval_store)
        kept = [case.name for case in cases if case.name.startswith("put: keeps outcomeUnknown")]
        self.assertEqual(len(kept), 1)
        self.assertEqual(await failing(cases), [])
        planted = approval_store_contract(lambda: DroppingStore("outcome_unknown"))
        self.assertEqual(await failing(planted), kept)
