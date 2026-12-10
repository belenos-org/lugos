# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/a2ui/test/usage/check-a-surface-before-rendering.test.ts
"""Task: check A2UI messages against the catalogue before a renderer sees them, and read the errors.

The guide prints three errors without asserting them:
https://github.com/belenos-org/lugos/blob/main/docs/guides/a2ui.md#failure-cases
"""

import math
from datetime import UTC, datetime
from typing import get_args

from lugos.a2ui import A2uiError, A2uiErrorCode, check_messages, read_catalog
from lugos.core import JsonValue
from lugos.testing import OfflineTestCase


def common(name: str) -> JsonValue:
    """Return a reference to an A2UI common type."""
    return {"$ref": f"common_types.json#/$defs/{name}"}


# A card at the top holds texts, a button and groups; a button holds only its Text label.
CATALOG = read_catalog(
    document={
        "catalogId": "example.com:hours",
        "components": {
            "Card": {
                "allowedParents": ["Surface"],
                "allowedChildren": ["Text", "Button", "Group"],
                "properties": {
                    "component": {"const": "Card"},
                    "title": common("DynamicString"),
                    "children": common("ChildList"),
                },
                "required": ["component", "children"],
            },
            "Text": {
                "allowedParents": ["Card", "Button", "Group"],
                "properties": {"component": {"const": "Text"}, "text": common("DynamicString")},
                "required": ["component", "text"],
            },
            "Icon": {
                "allowedParents": ["Card", "Button"],
                "properties": {"component": {"const": "Icon"}, "name": {"type": "string"}},
                "required": ["component", "name"],
            },
            "Button": {
                "allowedParents": ["Card"],
                "allowedChildren": ["Text"],
                "properties": {
                    "component": {"const": "Button"},
                    "child": common("ComponentId"),
                    "action": common("Action"),
                },
                "required": ["component", "child", "action"],
            },
            "Group": {
                "allowedParents": ["Card", "Group"],
                "properties": {"component": {"const": "Group"}, "children": common("ChildList")},
                "required": ["component", "children"],
            },
        },
    }
)


def surface(components: list[JsonValue]) -> list[JsonValue]:
    """Return the a2ui_operations list of one surface, as a tool's render would build it."""
    return [
        {
            "version": "1.0",
            "createSurface": {
                "surfaceId": "hours",
                "catalogId": "example.com:hours",
                "components": components,
                "dataModel": {"title": "Opening hours", "day": "monday"},
            },
        }
    ]


def at(index: int, rest: str = "") -> str:
    """Return the JSON Pointer of a component, or of a place inside it."""
    return f"/0/createSurface/components/{index}{rest}"


def root(*children: JsonValue) -> dict[str, JsonValue]:
    """Return the root Card holding `children`."""
    return {"id": "root", "component": "Card", "children": list(children)}


class CheckASurfaceBeforeRenderingTest(OfflineTestCase):
    """Check a surface before rendering."""

    def test_valid_surface(self) -> None:
        """given a surface that uses bindings, a non-ASCII id, an action with context values of
        every kind, accessibility and extensions, when checkMessages checks it, then it returns no
        error; with the smallest catalogue, one Text with a string text, a text that is not a
        string is the only error
        """
        errors: list[A2uiError] = check_messages(
            catalog=CATALOG,
            payload=surface(
                [
                    {
                        "id": "root",
                        "component": "Card",
                        "title": {"@path": "/title"},
                        "children": ["hours", "café", "confirm"],
                        "@metadata": {"extensions": {"trace_id": "abc"}},
                    },
                    {
                        "id": "hours",
                        "component": "Text",
                        "text": "Open from 8:00.",
                        "@accessibility": {
                            "label": {"@path": "/title"},
                            "live": "assertive",
                            "hidden": False,
                        },
                    },
                    # Ids are Unicode identifiers: a letter or _ first, then letters, digits or _.
                    {"id": "café", "component": "Text", "text": "Coffee from 7:00."},
                    {
                        "id": "confirm",
                        "component": "Button",
                        "child": "confirm_label",
                        "action": {
                            "event": {
                                "name": "confirm",
                                "userMessage": {"@path": "/title"},
                                "context": {
                                    "day": {"@path": "/day"},
                                    "guests": 2,
                                    "urgent": True,
                                    "note": "window",
                                },
                            }
                        },
                    },
                    {"id": "confirm_label", "component": "Text", "text": "Confirm"},
                ]
            ),
        )
        self.assertEqual(errors, [])

        # The smallest catalogue: one Text component with a string text property. allowedParents,
        # allowedChildren and the common types are optional; an empty list of errors means valid.
        texts = read_catalog(
            document={
                "catalogId": "example.com:texts",
                "components": {
                    "Text": {
                        "properties": {"component": {"const": "Text"}, "text": {"type": "string"}},
                        "required": ["component", "text"],
                    }
                },
            }
        )

        def message(text: JsonValue) -> list[JsonValue]:
            return [
                {
                    "version": "1.0",
                    "createSurface": {
                        "surfaceId": "hello",
                        "catalogId": "example.com:texts",
                        "components": [{"id": "root", "component": "Text", "text": text}],
                    },
                }
            ]

        self.assertEqual(check_messages(catalog=texts, payload=message("Hello.")), [])
        self.assertEqual(
            [
                (error.code, error.surface_id, error.path)
                for error in check_messages(catalog=texts, payload=message(42))
            ],
            [("VALIDATION_FAILED", "hello", "/0/createSurface/components/0/text")],
        )

    def test_one_rule_each(self) -> None:
        """given surfaces that each break one rule of the catalogue or of the tree, when
        checkMessages checks each, then it returns that error with its A2UI code, the surface id
        and a JSON Pointer to the faulty place
        """
        failed: A2uiErrorCode = "VALIDATION_FAILED"
        go: JsonValue = {"event": {"name": "go"}}
        cases: list[tuple[str, list[JsonValue], A2uiErrorCode, str]] = [
            (
                "a component the catalogue does not declare",
                [root("map"), {"id": "map", "component": "Map", "url": "harbour.png"}],
                failed,
                at(1, "/component"),
            ),
            (
                "a missing required property",
                [root("hours"), {"id": "hours", "component": "Text"}],
                failed,
                at(1, "/text"),
            ),
            (
                "an extension key that is not an identifier",
                [{**root(), "@metadata": {"extensions": {"trace-id": "abc"}}}],
                failed,
                at(0, "/@metadata/extensions/trace-id"),
            ),
            (
                "an id that starts with a digit",
                [root("1st"), {"id": "1st", "component": "Text", "text": "Open from 8:00."}],
                failed,
                at(1, "/id"),
            ),
            ("an entry that is not a component", [root(), "Open from 8:00."], failed, at(1)),
            (
                'a binding written { path } instead of { "@path" }',
                [root("hours"), {"id": "hours", "component": "Text", "text": {"path": "/title"}}],
                failed,
                at(1, "/text"),
            ),
            (
                "@metadata holding anything but extensions",
                [{**root(), "@metadata": {"trace": "abc"}}],
                failed,
                at(0, "/@metadata/trace"),
            ),
            (
                "a component without an id",
                [root(), {"component": "Text", "text": "Open from 8:00."}],
                failed,
                at(1, "/id"),
            ),
            (
                "no component with the id root",
                [{"id": "main", "component": "Card", "children": []}],
                failed,
                "/0/createSurface/components",
            ),
            (
                "two components with the same id",
                [
                    root("hours"),
                    {"id": "hours", "component": "Text", "text": "Open from 8:00."},
                    {"id": "hours", "component": "Text", "text": "Closed on Sunday."},
                ],
                failed,
                at(2, "/id"),
            ),
            (
                "a component no parent holds",
                [root(), {"id": "lost", "component": "Text", "text": "Nobody holds me."}],
                failed,
                at(1),
            ),
            (
                "a cycle of children",
                [
                    root("more"),
                    {"id": "more", "component": "Group", "children": ["again"]},
                    {"id": "again", "component": "Group", "children": ["more"]},
                ],
                failed,
                at(2, "/children/0"),
            ),
            (
                "a child reference to no component",
                [root("hours", "ghost"), {"id": "hours", "component": "Text", "text": "Hi"}],
                failed,
                at(0, "/children/1"),
            ),
            (
                "an action event without a name",
                [
                    root("go"),
                    {"id": "go", "component": "Button", "child": "label", "action": {"event": {}}},
                    {"id": "label", "component": "Text", "text": "Go"},
                ],
                failed,
                at(1, "/action/event/name"),
            ),
            (
                "a child its parent's allowedChildren excludes",
                [
                    root("go"),
                    {"id": "go", "component": "Button", "child": "arrow", "action": go},
                    {"id": "arrow", "component": "Icon", "name": "arrow"},
                ],
                "UNALLOWED_CHILD",
                at(1, "/child"),
            ),
            (
                "a child under a parent its allowedParents excludes",
                [
                    root("more"),
                    {"id": "more", "component": "Group", "children": ["go"]},
                    {"id": "go", "component": "Button", "child": "label", "action": go},
                    {"id": "label", "component": "Text", "text": "Go"},
                ],
                "UNALLOWED_PARENT",
                at(2),
            ),
        ]
        found = [
            (
                rule,
                [
                    (error.code, error.surface_id, error.path)
                    for error in check_messages(catalog=CATALOG, payload=surface(components))
                ],
            )
            for rule, components, _, _ in cases
        ]
        self.assertEqual(found, [(rule, [(code, "hours", path)]) for rule, _, code, path in cases])

        # The codes are A2UI's own three.
        self.assertEqual(
            get_args(A2uiErrorCode), ("VALIDATION_FAILED", "UNALLOWED_PARENT", "UNALLOWED_CHILD")
        )

    def test_not_one_create_surface(self) -> None:
        """given a2ui_operations lists that are not exactly one createSurface message, when
        checkMessages checks each, then it returns VALIDATION_FAILED errors whose paths name the
        faulty message or field
        """
        components: list[JsonValue] = [{"id": "root", "component": "Card", "children": []}]
        create: dict[str, JsonValue] = {
            "surfaceId": "hours",
            "catalogId": "example.com:hours",
            "components": components,
        }
        message: dict[str, JsonValue] = {"version": "1.0", "createSurface": create}
        cases: list[tuple[list[JsonValue], list[str]]] = [
            ([message, message], [""]),
            (["createSurface"], ["/0"]),
            ([{**message, "version": "0.9"}], ["/0/version"]),
            (
                [
                    {
                        "version": "1.0",
                        "createSurface": {**create, "catalogId": "example.com:menu"},
                    }
                ],
                ["/0/createSurface/catalogId"],
            ),
            ([{"version": "1.0"}], ["/0/createSurface"]),
            (
                [
                    {
                        "version": "1.0",
                        "createSurface": {
                            "catalogId": "example.com:hours",
                            "components": components,
                        },
                    }
                ],
                ["/0/createSurface/surfaceId"],
            ),
            # theme belongs to A2UI's createSurface, but lugos refuses it.
            (
                [{"version": "1.0", "createSurface": {**create, "theme": {"primary": "#000"}}}],
                ["/0/createSurface/theme"],
            ),
            (
                [{"version": "1.0", "createSurface": {"surfaceId": "hours"}}],
                ["/0/createSurface/catalogId", "/0/createSurface/components"],
            ),
        ]
        for operations, paths in cases:
            errors = check_messages(catalog=CATALOG, payload=operations)
            self.assertEqual([error.path for error in errors], paths)
            self.assertTrue(all(error.code == "VALIDATION_FAILED" for error in errors))

    def test_not_json_data(self) -> None:
        """given a dataModel holding Infinity, a Date, or values nested past the bound of 64
        levels, when checkMessages checks each, then it returns VALIDATION_FAILED at the place of
        the value that is not JSON data
        """

        def paths(data_model: dict[str, object]) -> list[tuple[str, str]]:
            create: dict[str, object] = {
                "surfaceId": "hours",
                "catalogId": "example.com:hours",
                "components": [{"id": "root", "component": "Card", "children": []}],
                "dataModel": data_model,
            }
            errors = check_messages(
                catalog=CATALOG, payload=[{"version": "1.0", "createSurface": create}]
            )
            return [(error.code, error.path) for error in errors]

        # A render that computes a value or copies a date writes data a client cannot parse.
        self.assertEqual(
            paths({"open": math.inf}), [("VALIDATION_FAILED", "/0/createSurface/dataModel/open")]
        )
        self.assertEqual(
            paths({"day": datetime.fromtimestamp(0, UTC)}),
            [("VALIDATION_FAILED", "/0/createSurface/dataModel/day")],
        )

        # The bound counts from the tool output { a2ui_operations }, where dataModel sits 4 levels
        # down: 60 more levels inside it are accepted; with 61, the value 64 levels down is refused.
        def nested(levels: int) -> dict[str, object]:
            value: object = "leaf"
            for _ in range(1, levels):
                value = {"next": value}
            return {"next": value}

        self.assertEqual(paths(nested(60)), [])
        self.assertEqual(
            paths(nested(61)),
            [("VALIDATION_FAILED", "/0/createSurface/dataModel" + "/next" * 60)],
        )
