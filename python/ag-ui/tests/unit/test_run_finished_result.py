# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/ag-ui/test/unit/run-finished-result.test.ts
"""RUN_FINISHED's `result` (ADR 0026, section 8; `lugos-7hl`).

AG-UI's schema (`conformance/ag-ui/schema.json`) forbids `null` as `RunFinishedEvent.result`, so
a run whose output is JSON `null` finishes without `result`, as one with no output does. Python
has no JSON-schema validator among its dependencies: the test validates each written event against
the vendored schema's root with the small validator below, which knows the keywords that schema
uses and fails on any other (M21 T16, finding S3); the `interop` stage also validates Python's
streams against the same schema (FR-PRO8).
"""

import re
from collections.abc import Mapping

from lugos.ag_ui import RunFinishedEvent, agui_event_to_json, agui_events
from lugos.core import UNSET, Absent, JsonValue, RunFinished, RunStarted
from lugos.testing import OfflineTestCase

from ..support.fixtures import ROOT, as_list, as_object, read_json

SCHEMA = ROOT / "conformance" / "ag-ui" / "schema.json"
# Keywords that annotate, or hold definitions, and constrain nothing.
_ANNOTATIONS = frozenset(
    {"description", "$anchor", "default", "contentEncoding", "title", "$schema", "$id", "$defs"}
)


def _is(value: JsonValue, kind: JsonValue) -> bool:
    """Return whether `value` is of the JSON type `kind`."""
    if kind == "null":
        return value is None
    if kind in ("integer", "number") and isinstance(value, bool):
        return False
    if kind == "integer":
        return isinstance(value, int) or (isinstance(value, float) and value.is_integer())
    types: dict[JsonValue, type | tuple[type, ...]] = {
        "number": (int, float),
        "string": str,
        "boolean": bool,
        "array": list,
        "object": dict,
    }
    return isinstance(value, types[kind])


class _Schema:
    """The vendored AG-UI schema, with the keywords it uses."""

    def __init__(self, root: Mapping[str, JsonValue]) -> None:
        self.root = root
        self.defs = as_object(root["$defs"])

    def resolve(self, ref: JsonValue) -> Mapping[str, JsonValue]:
        """Return the definition a local `$ref` names."""
        assert isinstance(ref, str) and ref.startswith("#/$defs/"), ref
        return as_object(self.defs[ref.removeprefix("#/$defs/")])

    def names(self, rule: Mapping[str, JsonValue]) -> set[str]:
        """Return the properties `rule` evaluates: its own, its `allOf`'s and its `$ref`'s."""
        names = set(as_object(rule.get("properties", {})))
        if "$ref" in rule:
            names |= self.names(self.resolve(rule["$ref"]))
        for each in as_list(rule.get("allOf", [])):
            names |= self.names(as_object(each))
        return names

    def problems(
        self, value: JsonValue, node: JsonValue | Mapping[str, JsonValue], at: str = "event"
    ) -> list[str]:
        """Return the problems of `value` against `node`."""
        rule = node if isinstance(node, Mapping) else as_object(node)
        found: list[str] = []
        for key, expected in rule.items():
            if key in _ANNOTATIONS or key == "properties":
                continue
            if key == "$ref":
                found += self.problems(value, self.resolve(expected), at)
            elif key == "allOf":
                for each in as_list(expected):
                    found += self.problems(value, each, at)
            elif key == "oneOf":
                # No match: the problems of the closest member, which name the faulty property.
                each_problems = [self.problems(value, each, at) for each in as_list(expected)]
                matches = sum(not each for each in each_problems)
                if matches == 0:
                    found += min(each_problems, key=len)
                elif matches > 1:
                    found.append(f"{at}: matches {matches} members of oneOf")
            elif key == "not":
                if not self.problems(value, expected, at):
                    found.append(f"{at}: matches a schema it must not")
            elif key == "const":
                if value != expected:
                    found.append(f"{at}: not {expected!r}")
            elif key == "enum":
                if value not in as_list(expected):
                    found.append(f"{at}: not one of {expected!r}")
            elif key == "type":
                kinds = expected if isinstance(expected, list) else [expected]
                if not any(_is(value, kind) for kind in kinds):
                    found.append(f"{at}: not of type {expected!r}")
            elif key == "required":
                if isinstance(value, dict):
                    missing = [name for name in as_list(expected) if name not in value]
                    found += [f"{at}.{name}: required" for name in missing]
            elif key in ("unevaluatedProperties", "additionalProperties"):
                if expected is False and isinstance(value, dict):
                    extra = sorted(set(value) - self.names(rule))
                    found += [f"{at}.{name}: not allowed" for name in extra]
            elif key == "items":
                if isinstance(value, list):
                    for index, item in enumerate(value):
                        found += self.problems(item, expected, f"{at}[{index}]")
            elif key == "minItems":
                if isinstance(value, list) and isinstance(expected, int) and len(value) < expected:
                    found.append(f"{at}: fewer than {expected} items")
            elif key in ("minimum", "maximum"):
                if isinstance(value, (int, float)) and isinstance(expected, (int, float)):
                    if (value < expected) if key == "minimum" else (value > expected):
                        found.append(f"{at}: beyond its {key} {expected}")
            elif key == "pattern":
                if isinstance(value, str) and isinstance(expected, str):
                    if re.search(expected, value) is None:
                        found.append(f"{at}: does not match {expected}")
            else:
                raise AssertionError(f"the schema uses a keyword this validator lacks: {key}")
        properties = as_object(rule.get("properties", {}))
        if isinstance(value, dict):
            for name, sub in properties.items():
                if name in value:
                    found += self.problems(value[name], sub, f"{at}.{name}")
        return found

    def event_problems(self, event: JsonValue) -> list[str]:
        """Return the problems of one event against the schema's root, which validates one."""
        return self.problems(event, self.root)


class RunFinishedResultTest(OfflineTestCase):
    """agui_events leaves `result` out of RUN_FINISHED unless the run has a non-null output."""

    def test_result(self) -> None:
        """FR-PMD19: given runs ending with output null, with no output and with output "Done.",
        when aguiEvents maps each, then every RUN_FINISHED passes the AG-UI schema, null and absent
        give no result, and the value gives result "Done."
        """
        schema = _Schema(read_json(SCHEMA))
        # The validator is not vacuous: a null result and a property the schema does not have
        # each fail.
        ids = {"type": "RUN_FINISHED", "threadId": "t1", "runId": "r1"}
        self.assertNotEqual(schema.event_problems({**ids, "result": None}), [])
        self.assertNotEqual(schema.event_problems({**ids, "output": "Done."}), [])
        cases: list[tuple[JsonValue | Absent, JsonValue | Absent]] = [
            (None, UNSET),
            (UNSET, UNSET),
            ("Done.", "Done."),
        ]
        for output, expected in cases:
            mapped = agui_events(
                events=[
                    RunStarted(run_id="lugos-1", agent="a"),
                    RunFinished(stop_reason="end", output=output),
                ],
                thread_id="t1",
                run_id="r1",
            )
            self.assertEqual([event.TYPE for event in mapped], ["RUN_STARTED", "RUN_FINISHED"])
            finished = mapped[1]
            assert isinstance(finished, RunFinishedEvent)
            written = agui_event_to_json(finished)
            self.assertEqual((output, schema.event_problems(written)), (output, []))
            self.assertEqual((output, finished.result), (output, expected))
            self.assertEqual((output, "result" in written), (output, expected is not UNSET))
            self.assertEqual((written["threadId"], written["runId"]), ("t1", "r1"))
