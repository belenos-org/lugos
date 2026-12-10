# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/a2ui/test/usage/read-a-closed-catalogue.test.ts
"""Task: read the application's closed catalogue at start-up, and learn why one is refused.

The guide shows a catalogue in use and one refused keyword (minLength):
https://github.com/belenos-org/lugos/blob/main/docs/guides/a2ui.md#failure-cases
"""

import re

from lugos.a2ui import Catalog, CatalogComponent, check_messages, read_catalog
from lugos.core import JsonValue, LugosConfigError
from lugos.testing import OfflineTestCase, deny_network


def refusal(document: object) -> LugosConfigError | None:
    """Return the error read_catalog raises for `document`, or None when it reads it."""
    try:
        read_catalog(document=document)
    except LugosConfigError as error:
        return error
    return None


class ReadAClosedCatalogueTest(OfflineTestCase):
    """Read a closed catalogue."""

    def test_read(self) -> None:
        """given the catalogue JSON an application ships, with a shared shape in its own $defs,
        when readCatalog reads it, then checkMessages accepts a surface built from its components
        and refuses any property the catalogue does not declare, even under additionalProperties
        true
        """
        catalog: Catalog = read_catalog(
            document={
                "catalogId": "example.com:hours",
                "$defs": {"Tone": {"enum": ["info", "warn"]}},
                "components": {
                    "Card": {
                        "allowedParents": ["Surface"],
                        "allowedChildren": ["Note"],
                        "properties": {
                            "component": {"const": "Card"},
                            "tone": {"$ref": "#/$defs/Tone"},
                            "children": {"$ref": "common_types.json#/$defs/ChildList"},
                        },
                        "required": ["component", "children"],
                        # Components stay closed whatever this says.
                        "additionalProperties": True,
                    },
                    "Note": {
                        "properties": {
                            "component": {"const": "Note"},
                            "text": {"$ref": "common_types.json#/$defs/DynamicString"},
                        },
                        "required": ["component", "text"],
                    },
                },
            }
        )

        self.assertEqual(catalog.catalog_id, "example.com:hours")
        self.assertEqual(list(catalog.components), ["Card", "Note"])
        card: CatalogComponent = catalog.components["Card"]
        self.assertEqual(card.allowed_children, ("Note",))
        # No rule in the catalogue: an empty tuple, so a Note may sit anywhere.
        self.assertEqual(catalog.components["Note"].allowed_parents, ())

        def surface(fields: dict[str, JsonValue]) -> list[JsonValue]:
            # dataModel is optional: this surface has none.
            components: list[JsonValue] = [
                {"id": "root", "component": "Card", "children": ["note"], **fields},
                {"id": "note", "component": "Note", "text": "Open from 8:00."},
            ]
            create: JsonValue = {
                "surfaceId": "hours",
                "catalogId": "example.com:hours",
                "components": components,
            }
            return [{"version": "1.0", "createSurface": create}]

        def found(fields: dict[str, JsonValue]) -> list[tuple[str, str | None, str]]:
            errors = check_messages(catalog=catalog, payload=surface(fields))
            return [(error.code, error.surface_id, error.path) for error in errors]

        self.assertEqual(found({"tone": "info"}), [])
        at = "/0/createSurface/components/0"
        self.assertEqual(found({"tone": "loud"}), [("VALIDATION_FAILED", "hours", f"{at}/tone")])
        self.assertEqual(found({"color": "red"}), [("VALIDATION_FAILED", "hours", f"{at}/color")])

    def test_one_rule_each(self) -> None:
        """FR-UI4: given catalogues each breaking one rule (no catalogId, a component without its
        constant or named Surface, a foreign $ref, patternProperties, functions, an unknown parent
        or child), when readCatalog reads each under denyNetwork, then each throws
        LugosConfigError naming the place, offline
        """
        text: dict[str, JsonValue] = {"component": {"const": "Text"}, "text": {"type": "string"}}

        def texts(**fields: JsonValue) -> JsonValue:
            return {"catalogId": "c", "components": {"Text": {"properties": text, **fields}}}

        def with_text(schema: JsonValue) -> JsonValue:
            return {
                "catalogId": "c",
                "components": {"Text": {"properties": {**text, "text": schema}}},
            }

        cases: list[tuple[str, JsonValue]] = [
            ("/catalogId", {"components": {"Text": {"properties": text}}}),
            (
                "/components/Text",
                {"catalogId": "c", "components": {"Text": {"properties": {"text": {}}}}},
            ),
            (
                "/components/Surface",
                {
                    "catalogId": "c",
                    "components": {"Surface": {"properties": {"component": {"const": "Surface"}}}},
                },
            ),
            (
                "/components/Text/properties/text/$ref",
                with_text({"$ref": "other_catalog.json#/$defs/Title"}),
            ),
            (
                "/components/Text/properties/text/$ref",
                with_text({"$ref": "common_types.json#/$defs/DynamicNumber"}),
            ),
            (
                "/components/Text/properties/meta/patternProperties",
                {
                    "catalogId": "c",
                    "components": {
                        "Text": {
                            "properties": {
                                **text,
                                "meta": {
                                    "type": "object",
                                    "patternProperties": {"^x": {"type": "string"}},
                                },
                            }
                        }
                    },
                },
            ),
            (
                "/functions",
                {
                    "catalogId": "c",
                    "components": {"Text": {"properties": text}},
                    "functions": {"uppercase": {"type": "object"}},
                },
            ),
            ("/components/Text/allowedChildren/1", texts(allowedChildren=["Text", "Image"])),
            ("/components/Text/allowedParents/0", texts(allowedParents=["Panel"])),
        ]

        network = deny_network()
        try:
            for place, document in cases:
                error = refusal(document)
                self.assertIsInstance(error, LugosConfigError, place)
                assert error is not None
                self.assertEqual(error.code, "config_invalid")
                self.assertIn(f"`{place}`", str(error))
            self.assertEqual(network.attempts, ())
        finally:
            network.restore()

    def test_malformed(self) -> None:
        """given catalogue documents with a malformed shape, a keyword outside the subset
        (minLength, as in the guide) or a reference to themselves, when readCatalog reads each,
        then each throws LugosConfigError naming the place to fix
        """

        def card(**properties: JsonValue) -> JsonValue:
            fields: JsonValue = {"component": {"const": "Card"}, **properties}
            return {"catalogId": "c", "components": {"Card": {"properties": fields}}}

        loop: dict[str, object] = {}
        loop["self"] = loop
        cases: list[tuple[str, object]] = [
            ("", "catalogue.json"),
            ("/components", {"catalogId": "c"}),
            ("/components/Card", {"catalogId": "c", "components": {"Card": 3}}),
            ("/functions", {"catalogId": "c", "components": {}, "functions": "none"}),
            ("/$defs", {"catalogId": "c", "components": {}, "$defs": []}),
            (
                "/$defs/Tone/additionalProperties",
                {
                    "catalogId": "c",
                    "components": {},
                    "$defs": {"Tone": {"additionalProperties": "no"}},
                },
            ),
            (
                "/components/Card/properties/title/minLength",
                card(title={"type": "string", "minLength": 1}),
            ),
            ("/components/Card/properties/size/type", card(size={"type": "text"})),
            ("/components/Card/properties/size/items", card(size={"items": 3})),
            (
                "/components/Card/properties/size/oneOf/0/minimum",
                card(size={"oneOf": [{"minimum": 1}]}),
            ),
            ("/components/Card/properties/size/$ref", card(size={"$ref": "#/$defs/Size"})),
            (
                "/components/Card/allowedParents",
                {
                    "catalogId": "c",
                    "components": {
                        "Card": {
                            "properties": {"component": {"const": "Card"}},
                            "allowedParents": "Surface",
                        }
                    },
                },
            ),
            # The place of a document that refers to itself is cut short, never endless.
            ("/deep/self/self", {"catalogId": "c", "components": {}, "deep": loop}),
        ]
        for place, document in cases:
            error = refusal(document)
            named = re.search(r"at `([^`]*)`", str(error)) if error else None
            self.assertEqual((place, named[1].startswith(place) if named else None), (place, True))
