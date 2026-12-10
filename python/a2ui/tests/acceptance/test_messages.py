# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/a2ui/test/acceptance/messages.oracle.test.ts
"""FR-UI1 and FR-UI2: check_messages against the closed catalogue written for lugos.

The reference's payloads and catalogue are read from `conformance/fixtures/a2ui/payloads.json`,
which the reference writes from its own test support. The A2UI oracle (`@a2ui/agent`) judges the
same file in `scripts/test/conformance/a2ui-fixtures.oracle.test.ts`: it accepts every valid
payload and refuses every protocol-rule case, so the oracle's half of each entry is checked there.
"""

from lugos.a2ui import check_messages, read_catalog
from lugos.testing import OfflineTestCase

from ..support.fixtures import FIXTURES, as_list, as_object, read_json

PAYLOADS = read_json(FIXTURES / "payloads.json")
CATALOG = read_catalog(document=PAYLOADS["catalog"])


class MessagesTest(OfflineTestCase):
    """A2UI messages against a closed catalogue."""

    def test_valid(self) -> None:
        """FR-UI1: given a closed catalogue written for lugos and valid payloads using every
        supported common type, @accessibility and @metadata.extensions, when checkMessages and the
        oracle check each payload, then checkMessages returns [] and the oracle accepts every
        payload
        """
        valid = list(map(as_object, as_list(PAYLOADS["valid"])))
        self.assertEqual(len(valid), 2)
        for case in valid:
            errors = check_messages(catalog=CATALOG, payload=case["payload"])
            self.assertEqual((case["name"], errors), (case["name"], []))

    def test_planted(self) -> None:
        """FR-UI2: given one planted payload per rule, each breaking exactly that rule, when
        checkMessages checks each and the oracle checks the protocol-rule cases, then
        checkMessages returns an error with the expected code and a path to the faulty place, and
        the oracle rejects every protocol-rule case
        """
        planted = list(map(as_object, as_list(PAYLOADS["planted"])))
        self.assertEqual(len(planted), 21)
        for case in planted:
            errors = check_messages(catalog=CATALOG, payload=case["payload"])
            self.assertGreater(len(errors), 0, case["rule"])
            self.assertEqual(
                (case["rule"], errors[0].path, [error.code for error in errors]),
                (case["rule"], case["path"], [case["code"]] * len(errors)),
            )
