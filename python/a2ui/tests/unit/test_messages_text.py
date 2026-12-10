# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: none
"""The texts of the errors name values as the reference writes them (D-1).

The reference writes a value with `String(value)` (`unknown component …`) and a schema value with
`JSON.stringify` (`expected …`); a Python dictionary with a key that is not a string is no JSON
data, as an object that is not plain is not in the reference.
"""

from lugos.a2ui import check_messages, read_catalog
from lugos.testing import OfflineTestCase

CATALOG = read_catalog(
    document={
        "catalogId": "c",
        "components": {
            "Slot": {
                "properties": {
                    "component": {"const": "Slot"},
                    "preset": {"const": {"theme": "dark", "size": 1.0}},
                    "size": {"enum": ["small", 2.0, True, None]},
                }
            }
        },
    }
)


def messages(component: dict[object, object]) -> list[str]:
    """Return the messages of a surface whose root is `component`."""
    create = {"surfaceId": "s", "catalogId": "c", "components": [{"id": "root", **component}]}
    payload = [{"version": "1.0", "createSurface": create}]
    return [error.message for error in check_messages(catalog=CATALOG, payload=payload)]


class MessagesTextTest(OfflineTestCase):
    """Values in error texts."""

    def test_string(self) -> None:
        """an unknown component is named by String(value): undefined when absent, a list joined by
        commas with null as nothing, an object as [object Object], a number as ECMAScript writes it
        """
        cases: list[tuple[dict[object, object], str]] = [
            ({}, "unknown component undefined"),
            ({"component": ["Text", None, True]}, "unknown component Text,,true"),
            ({"component": {"name": "Text"}}, "unknown component [object Object]"),
            ({"component": 1.0}, "unknown component 1"),
            ({"component": None}, "unknown component null"),
        ]
        for component, message in cases:
            self.assertEqual(messages(component), [message])

    def test_json_stringify(self) -> None:
        """a const or an enum is named by JSON.stringify(value), compact, numbers as ECMAScript
        writes them
        """
        found = messages({"component": "Slot", "preset": {"theme": "light"}, "size": "huge"})
        self.assertEqual(
            found,
            ['expected {"theme":"dark","size":1}', 'expected one of ["small",2,true,null]'],
        )

    def test_key_not_a_string(self) -> None:
        """a dictionary with a key that is not a string is no JSON data, refused at its place"""
        found = check_messages(catalog=CATALOG, payload=[{"version": "1.0", 1: "x"}])
        self.assertEqual(
            [(e.path, e.message) for e in found], [("/0", "not JSON data nested at most 64 deep")]
        )
