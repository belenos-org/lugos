# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/a2a/test/conformance/fixture.test.ts
"""FR-ACF1: the vendored fixture of the A2A client tests and requirements that M7 ports offline.

ACTS, draft, and the TCK's client requirements (ADR 0011, section 11): the fixture lists the
applicable ones, each with the criterion whose test ports it and the adaptations lugos makes, and
the one that does not apply, with its reason.
"""

from lugos.testing import OfflineAsyncTestCase

from .fixture import ADAPTATIONS, ENTRIES, SOURCES, Adaptation, Applicable, applicable, served

PORTED = {
    "CLIENT-PARSE-001": "FR-ACF2",
    "CLIENT-PARSE-002": "FR-ACF2",
    "CLIENT-PARSE-003": "FR-ACF2",
    "CLIENT-PARSE-004": "FR-ACF2",
    "CLIENT-PARSE-005": "FR-ACF2",
    "CLIENT-PARSE-006": "FR-ACF2",
    "CLIENT-CAP-001": "FR-ACF3",
    "CORE-MULTI-001": "FR-A2A8",
    "VER-CLIENT-001": "FR-ACF3",
    "VER-CLIENT-002": "FR-ACF3",
    "CARD-CLIENT-001": "FR-ACF3",
}
"""The applicable entries and the criteria of the M7 specification that port them."""

ADAPTED: dict[str, tuple[Adaptation, ...]] = {
    "CLIENT-PARSE-001": ("jsonRpcId",),
    "CLIENT-PARSE-002": ("jsonRpcId",),
    "CLIENT-PARSE-003": ("jsonRpcId", "getTaskAsSendMessage", "wrapTask"),
    "CLIENT-PARSE-004": ("jsonRpcId", "getTaskAsSendMessage"),
    "CLIENT-PARSE-005": ("jsonRpcId",),
    "CLIENT-PARSE-006": ("jsonRpcId", "getTaskAsSendMessage", "wrapTask"),
    "VER-CLIENT-002": ("servedPatchVersion",),
}
"""The adaptations each entry needs (ADR 0011, section 11); every other entry needs none."""


class FixtureTest(OfflineAsyncTestCase):
    """the A2A conformance fixture."""

    def test_fixture(self) -> None:
        """FR-ACF1: given a vendored fixture of the A2A client tests and requirements, with their
        sources (ACTS, draft, a2aproject/a2a-itk at 604239c697,
        scenarios/acts/client-parsing.acts.yaml, mirrored from the open pull requests #1882 and
        #2227 of a2aproject/A2A; the TCK, a2aproject/a2a-tck at 5e6f37c2d3,
        tck/requirements/versioning.py and agent_card.py), when the fixture is read, then it lists
        CLIENT-PARSE-001 to -006, CLIENT-CAP-001, CORE-MULTI-001, VER-CLIENT-001, VER-CLIENT-002
        and CARD-CLIENT-001 as applicable, each marked draft or released and with the criterion
        whose test ports it, CLIENT-AUTH-001 as not applicable with its reason, and each
        adaptation named on its entry
        """
        acts, tck = SOURCES["acts"], SOURCES["tck"]
        self.assertEqual(
            {key: acts[key] for key in ("repository", "commit", "clientParsing", "multiTurn")}
            | {"status": acts["status"]},
            {
                "repository": "a2aproject/a2a-itk",
                "commit": "604239c697",
                "clientParsing": "scenarios/acts/client-parsing.acts.yaml",
                "multiTurn": "scenarios/acts/multi-turn.acts.yaml",
                "status": "draft",
            },
        )
        self.assertIn("#1882", acts["mirrorOf"])
        self.assertIn("#2227", acts["mirrorOf"])
        self.assertEqual(
            {
                key: tck[key]
                for key in ("repository", "commit", "versioning", "agentCard", "status")
            },
            {
                "repository": "a2aproject/a2a-tck",
                "commit": "5e6f37c2d3",
                "versioning": "tck/requirements/versioning.py",
                "agentCard": "tck/requirements/agent_card.py",
                "status": "released",
            },
        )

        ids = [entry.id for entry in ENTRIES]
        self.assertEqual(len(set(ids)), len(ids))
        ported = [entry for entry in ENTRIES if isinstance(entry, Applicable)]
        self.assertEqual({entry.id: entry.criterion for entry in ported}, PORTED)
        for entry in ENTRIES:
            from_acts = entry.at.file.startswith("scenarios/acts/")
            self.assertEqual(entry.status, "draft" if from_acts else "released", entry.id)
            self.assertNotEqual(entry.title, "", entry.id)
            self.assertGreater(entry.at.line, 0, entry.id)

        skipped = [entry for entry in ENTRIES if not isinstance(entry, Applicable)]
        self.assertEqual([entry.id for entry in skipped], ["CLIENT-AUTH-001"])
        self.assertIn("no extended card", skipped[0].reason)

        for entry in ported:
            self.assertEqual(entry.adaptations, ADAPTED.get(entry.id, ()), entry.id)
            for adaptation in entry.adaptations:
                self.assertNotEqual(ADAPTATIONS[adaptation], "")
            if entry.id.startswith("CLIENT-PARSE-"):
                payload = entry.payload or {}
                self.assertEqual(payload.get("id"), f"req-{entry.id[-3:]}", entry.id)
            else:
                self.assertIsNone(entry.payload, entry.id)
                self.assertNotIn(entry.how, (None, ""), entry.id)

        wrapped = served(applicable("CLIENT-PARSE-003"))
        golden = applicable("CLIENT-PARSE-003").payload or {}
        self.assertEqual(wrapped.get("result"), {"task": golden.get("result")})
        self.assertIs(
            served(applicable("CLIENT-PARSE-001")), applicable("CLIENT-PARSE-001").payload
        )
