# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/a2ui/test/usage/describe-properties-with-the-schema-subset.test.ts
"""Task: describe a component's properties with the supported JSON Schema subset.

The subset is type, const, enum, oneOf and $ref into the catalogue's own $defs; this shows how
check_messages reads them:
https://github.com/belenos-org/lugos/tree/main/python/a2ui/README.md#supported-scope
"""

from lugos.a2ui import check_messages, read_catalog
from lugos.core import JsonValue
from lugos.testing import OfflineTestCase

CATALOG = read_catalog(
    document={
        "catalogId": "example.com:booking",
        "$defs": {
            # A shape that refers to itself never ends: checking against it must still stop.
            "Loop": {"$ref": "#/$defs/Loop"},
            "Fork": {"oneOf": [{"$ref": "#/$defs/Fork"}, {"$ref": "#/$defs/Fork"}]},
        },
        "components": {
            "Slot": {
                "allowedParents": ["Surface"],
                "properties": {
                    "component": {"const": "Slot"},
                    "preset": {"const": {"theme": "dark", "density": [1, 2]}},
                    "guests": {"type": "integer"},
                    # A property that may be left empty: a date, or null.
                    "deadline": {"oneOf": [{"type": "string"}, {"type": "null"}]},
                    "size": {"enum": ["small", "large"]},
                    "table": {"enum": [{"seats": 2, "window": True}]},
                    # 'today' matches both forms: oneOf wants exactly one.
                    "when": {"oneOf": [{"type": "string"}, {"enum": ["today", "tomorrow"]}]},
                    "looping": {"$ref": "#/$defs/Loop"},
                    "forking": {"$ref": "#/$defs/Fork"},
                },
                "required": ["component"],
            }
        },
    }
)


def slot(fields: dict[str, JsonValue]) -> list[JsonValue]:
    """Return a surface of one Slot holding `fields`."""
    return [
        {
            "version": "1.0",
            "createSurface": {
                "surfaceId": "booking",
                "catalogId": "example.com:booking",
                "components": [{"id": "root", "component": "Slot", **fields}],
            },
        }
    ]


def paths(fields: dict[str, JsonValue]) -> list[str]:
    """Return the places of the errors of a Slot holding `fields`."""
    return [error.path for error in check_messages(catalog=CATALOG, payload=slot(fields))]


AT = "/0/createSurface/components/0"


class DescribePropertiesWithTheSchemaSubsetTest(OfflineTestCase):
    """Describe properties with the schema subset."""

    def test_subset(self) -> None:
        """given a catalogue with type, const, enum, oneOf and self-referencing $defs, when
        checkMessages checks values against them, then integer refuses a fraction, null accepts
        only null, const and enum compare by value whatever the key order, oneOf needs exactly one
        matching form, and a $ref that never ends gives an error instead of hanging
        """
        self.assertEqual(
            paths({"preset": {"density": [1, 2], "theme": "dark"}, "size": "small"}), []
        )
        self.assertEqual(paths({"preset": {"theme": "dark", "density": [2, 1]}}), [f"{AT}/preset"])
        self.assertEqual(paths({"size": "huge"}), [f"{AT}/size"])
        self.assertEqual(paths({"table": {"window": True, "seats": 2}}), [])
        self.assertEqual(paths({"table": {"window": True, "seats": 4}}), [f"{AT}/table"])
        self.assertEqual(paths({"guests": 2}), [])
        self.assertEqual(paths({"guests": 1.5}), [f"{AT}/guests"])
        self.assertEqual(paths({"deadline": "2026-12-24"}), [])
        self.assertEqual(paths({"deadline": None}), [])
        self.assertEqual(paths({"deadline": 0}), [f"{AT}/deadline"])

        self.assertEqual(paths({"when": "next week"}), [])
        [twice] = check_messages(catalog=CATALOG, payload=slot({"when": "today"}))
        self.assertEqual((twice.code, twice.path), ("VALIDATION_FAILED", f"{AT}/when"))
        self.assertIn("2 of the allowed forms", twice.message)

        self.assertEqual(paths({"looping": "x"}), [f"{AT}/looping"])
        self.assertEqual(paths({"forking": "x"}), [f"{AT}/forking"])
