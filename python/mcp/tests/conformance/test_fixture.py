# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/mcp/test/conformance/fixture.test.ts
"""FR-CF1: the vendored fixture of the official conformance suite's client scenarios.

The reference reads its `scenarios.ts`; Python reads the shared fixtures written from it
(`conformance/fixtures/mcp/scenarios`), one per applicable scenario, each with its suite, the
criterion whose test ports it (its title) and its checks. The not-applicable scenarios, all
`auth/`, stay in the reference's module: the shared fixtures hold only what a port replays.
"""

from lugos.testing import OfflineTestCase

from ..support.exchanges import SCENARIOS, read_fixture

PORTED = {
    "tools_call": "FR-CF2",
    "request-metadata": "FR-CF2",
    "sep-2322-client-request-state": "FR-CF3",
    "http-standard-headers": "FR-CF4",
    "http-custom-headers": "FR-CF4",
    "http-invalid-tool-headers": "FR-CF4",
    "json-schema-ref-no-deref": "FR-CF5",
}


class FixtureTest(OfflineTestCase):
    """the conformance fixture."""

    def test_fixture(self) -> None:
        """FR-CF1: given a vendored fixture of the 2026-07-28 client scenarios and their checks,
        with its source (@modelcontextprotocol/conformance 0.2.0-alpha.12,
        requirements/2026-07-28.yaml and each scenario’s checks), when the fixture is read, then
        it lists the seven non-auth scenarios as applicable, each with the criterion whose test
        ports it and its checks, and every other required scenario as not applicable with its
        reason
        """  # noqa: RUF002 (the reference title's apostrophe, verbatim)
        fixtures = [read_fixture(path) for path in sorted(SCENARIOS.glob("*.json"))]
        criteria: dict[str, str] = {}
        for fixture in fixtures:
            name, title, checks = fixture["scenario"], fixture["title"], fixture["checks"]
            assert isinstance(name, str) and isinstance(title, str) and isinstance(checks, list)
            criteria[name] = title.split(":")[0]
            with self.subTest(name):
                self.assertEqual(
                    fixture["suite"],
                    {
                        "package": "@modelcontextprotocol/conformance",
                        "version": "0.2.0-alpha.12",
                        "specVersion": "2026-07-28",
                    },
                )
                self.assertNotEqual(checks, [])
                names = [check["name"] for check in checks if isinstance(check, dict)]
                self.assertEqual(len(set(names)), len(checks), f"{name}: check names are unique")
                for check in checks:
                    assert isinstance(check, dict)
                    self.assertNotEqual(check["id"], "")
                    self.assertNotEqual(check["name"], "")
        self.assertEqual(criteria, PORTED)
        self.assertFalse(any(name.startswith("auth/") for name in criteria))
