# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""The shared A2UI fixtures (ADR 0024, section 7; FR-PRO5), replayed through `check_messages`.

`conformance/fixtures/a2ui/payloads.json` holds the catalogue of the reference's tests, its valid
payloads and one planted payload per rule, each with the errors the reference's `checkMessages`
returns; `vectors.json` the reference's errors on the official A2UI validator vectors vendored,
adapted, in `conformance/a2ui/validator_v1_0.json`, whose verdicts are the suite's own.
"""

from lugos.a2ui import check_messages, read_catalog
from lugos.testing import OfflineTestCase

from ..support.fixtures import FIXTURES, VENDORED, as_list, as_object, errors_json, read_json


class A2uiFixturesTest(OfflineTestCase):
    """check_messages gives the reference's errors on every shared payload and vector."""

    def test_payloads(self) -> None:
        """FR-PRO5: given the shared A2UI payloads, valid and planted, and their catalogue, when
        check_messages checks each, then it gives each fixture's errors exactly (code, surfaceId,
        path, message), in order
        """
        fixture = read_json(FIXTURES / "payloads.json")
        catalog = read_catalog(document=fixture["catalog"])
        cases = [*as_list(fixture["valid"]), *as_list(fixture["planted"])]
        self.assertEqual(len(cases), 23)
        for case in map(as_object, cases):
            name = case.get("name", case.get("rule"))
            found = errors_json(check_messages(catalog=catalog, payload=case["payload"]))
            self.assertEqual((name, found), (name, case["errors"]))

    def test_vectors(self) -> None:
        """FR-PRO5: given the adapted official A2UI vectors, each with its own catalogue, when
        check_messages checks each, then it gives the reference's errors exactly and each adapted
        vector's verdict: valid without error, otherwise an error of the expected code and place
        """
        recorded = {
            str(as_object(case)["name"]): as_object(case)["errors"]
            for case in as_list(read_json(FIXTURES / "vectors.json")["cases"])
        }
        vectors = as_list(read_json(VENDORED)["cases"])
        self.assertEqual(len(vectors), 6)
        for vector in map(as_object, vectors):
            name = vector["name"]
            catalog = read_catalog(document=vector["catalog"])
            errors = check_messages(catalog=catalog, payload=vector["messages"])
            self.assertEqual((name, errors_json(errors)), (name, recorded[str(name)]))
            self.assertEqual((name, errors == []), (name, vector["valid"]))
            expected = as_object(vector.get("expected", {}))
            if "code" in expected:
                self.assertIn(expected["code"], [error.code for error in errors])
            if "path" in expected:
                self.assertIn(expected["path"], [error.path for error in errors])
