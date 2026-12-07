# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/governance/test/usage/write-audit-entries-as-json-lines.test.ts
"""Write audit entries as JSON lines.

Task: keep an audit trail as JSON lines, one entry per line, with the sink the audit wrappers write
to.
"""

import json

from lugos.governance import AuditEntry, AuditOptions, AuditSink, audit_entry_to_json
from lugos.testing import OfflineAsyncTestCase, fixed_clock


class WriteAuditEntriesAsJsonLinesTest(OfflineAsyncTestCase):
    """Write audit entries as JSON lines."""

    async def test_lines(self) -> None:
        """given a sink that appends JSON lines, when it receives audit entries, then each line
        parses back to its entry and holds strings, numbers and booleans only
        """
        lines: list[str] = []

        # The sink is yours: a file, a log pipeline or a table. It is awaited, and when it raises
        # the audited operation fails with `audit_failed` (fail-closed): wrap it yourself to fail
        # open. `audit_entry_to_json` writes the reference's camelCase keys, in the entry's order.
        async def append(entry: AuditEntry) -> None:
            lines.append(json.dumps(audit_entry_to_json(entry)) + "\n")

        sink: AuditSink = append
        options = AuditOptions(sink=sink, clock=fixed_clock(1_000), actor="ops", tenant="A")

        entries: list[AuditEntry] = [
            {
                "type": "store.deleted",
                "at": 1_000,
                "actor": "ops",
                "tenant": "A",
                "store": "run",
                "id": "run-1",
                "outcome": "ok",
            },
            {
                "type": "store.pruned",
                "at": 1_000,
                "actor": "ops",
                "tenant": "A",
                "store": "conversation",
                "count": 2,
                "before": 500,
            },
        ]
        for entry in entries:
            written = options.sink(entry)
            if written is not None:
                await written

        self.assertEqual([json.loads(line) for line in lines], entries)
        self.assertTrue(all(line.endswith("\n") and "\n" not in line[:-1] for line in lines))
        for line in lines:
            for value in json.loads(line).values():
                self.assertIsInstance(value, str | int | float | bool)

        # Content stays out of entries by default: free-text reasons only with `content="entry"`.
        self.assertEqual(options.content, "none")
