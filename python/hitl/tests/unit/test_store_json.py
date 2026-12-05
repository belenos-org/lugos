# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""`MemoryApprovalStore.from_json` refuses what is not the reference's JSON form (divergence D-2).

The managed form adds a tenant, labels and `updatedAt` to each row; each of them, and the rows
themselves, must have the reference's types.
"""

from lugos.core import JsonValue, LugosError
from lugos.hitl import MemoryApprovalStore
from lugos.testing import OfflineTestCase, fixed_clock


class StoreJsonTest(OfflineTestCase):
    """The approval store's JSON form, read back."""

    def test_refuses_malformed_forms(self) -> None:
        """given JSON forms that are not a store, with a row that is not an object, a run that is
        not a stored run, or a tenant, labels or updatedAt of the wrong type, when from_json reads
        them, then each raises a LugosError coded wire_invalid
        """
        run: dict[str, JsonValue] = {"runId": "r", "state": {}, "version": 1, "claimed": False}
        forms: list[JsonValue] = [
            [],
            {"runs": []},
            {"runs": {}, "records": []},
            {"runs": ["row"], "records": []},
            {"runs": [{**run, "version": True}], "records": []},
            {"runs": [{**run, "tenant": 1}], "records": []},
            {"runs": [{**run, "labels": {"team": 1}}], "records": []},
            {"runs": [{**run, "labels": ["team"]}], "records": []},
            {"runs": [{**run, "updatedAt": "100"}], "records": []},
            {"runs": [{**run, "updatedAt": False}], "records": []},
        ]
        for form in forms:
            with self.subTest(form=form), self.assertRaises(LugosError) as raised:
                MemoryApprovalStore.from_json(form, fixed_clock(0))
            self.assertEqual(raised.exception.code, "wire_invalid")

    def test_plain_form(self) -> None:
        """given a managed form with a tenant, labels and times, when a store given no clock reads
        it and writes it back, then each row keeps its tenant and loses its labels and time, as a
        store written before M14
        """
        form: JsonValue = {
            "runs": [],
            "records": [
                {
                    "requestId": "q",
                    "runId": "r",
                    "assignees": [],
                    "createdAt": 0,
                    "expiresAt": 1,
                    "status": "pending",
                    "version": 0,
                    "tenant": "acme",
                    "labels": {"team": "support"},
                    "updatedAt": 5,
                }
            ],
        }
        written = MemoryApprovalStore.from_json(form).to_json()
        self.assertEqual(
            written,
            {
                "runs": [],
                "records": [
                    {
                        "requestId": "q",
                        "runId": "r",
                        "assignees": [],
                        "createdAt": 0,
                        "expiresAt": 1,
                        "status": "pending",
                        "version": 0,
                        "tenant": "acme",
                    }
                ],
            },
        )
        self.assertEqual(MemoryApprovalStore.from_json(form, fixed_clock(0)).to_json(), form)
