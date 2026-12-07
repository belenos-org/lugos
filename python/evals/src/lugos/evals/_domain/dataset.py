# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""Reads and writes a golden set's cases as JSONL text (ADR 0007, section 5).

The caller reads and writes the file, so a dataset is versioned with the application and this
package touches no file system.
"""

import dataclasses
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import TypeGuard

from lugos.core import UNSET, JsonValue, LugosConfigError, json_text

from .json import WHITESPACE, parse
from .score import EvalCase, Expected, TrajectoryEntry

_TYPED = ("id", "shouldAbstain", "expected")


@dataclass(frozen=True, slots=True, kw_only=True)
class JsonCase(EvalCase):
    """A case read from JSONL: its typed fields, and `fields`, the line's object as read.

    `fields` holds every member of the line, the typed ones included, in the line's order; the
    other members are the caller's to check.
    """

    fields: Mapping[str, JsonValue]


def _entry(value: JsonValue) -> TrajectoryEntry | None:
    """Read an entry: a string `name`, and either an `input` or a string `raw`, not both."""
    if not isinstance(value, dict) or not isinstance(name := value.get("name"), str):
        return None
    if "raw" in value:
        raw = value["raw"]
        valid = isinstance(raw, str) and "input" not in value
        return TrajectoryEntry(name=name, raw=raw) if valid and isinstance(raw, str) else None
    return TrajectoryEntry(name=name, input=value["input"]) if "input" in value else None


def _expected(value: JsonValue) -> Expected:
    """Read `{ output?, trajectory? }`; raise `ValueError` on another shape."""
    if not isinstance(value, dict):
        raise ValueError("expected")
    output, trajectory = value.get("output", UNSET), value.get("trajectory", UNSET)
    if trajectory is UNSET:
        return Expected(output=output)
    entries = [_entry(item) for item in trajectory] if isinstance(trajectory, list) else [None]
    checked = tuple(entry for entry in entries if entry is not None)
    if len(checked) != len(entries):
        raise ValueError("expected")
    return Expected(output=output, trajectory=checked)


def _read_line(line: str, number: int) -> JsonCase:
    try:
        value = parse(line)
    except ValueError:
        raise LugosConfigError(f"line {number}: not JSON") from None
    if not isinstance(value, dict):
        raise LugosConfigError(f"line {number}: not a JSON object")
    id, should_abstain = value.get("id"), value.get("shouldAbstain")
    if not isinstance(id, str):
        raise LugosConfigError(f"line {number}: no string id")
    if "shouldAbstain" in value and not isinstance(should_abstain, bool):
        raise LugosConfigError(f"line {number}: shouldAbstain is not a boolean")
    try:
        expected = _expected(value["expected"]) if "expected" in value else None
    except ValueError:
        message = f"line {number}: expected is not {{ output?, trajectory? }}"
        raise LugosConfigError(message) from None
    abstain = should_abstain if isinstance(should_abstain, bool) else None
    return JsonCase(id=id, should_abstain=abstain, expected=expected, fields=value)


def read_cases(text: str) -> tuple[JsonCase, ...]:
    """Read one JSON object per line, in file order; blank lines are skipped.

    A line that is not a JSON object, has no string `id`, has a non-boolean `shouldAbstain`, an
    `expected` that is not `{ output?, trajectory? }` or repeats an `id` raises
    `LugosConfigError` naming its line (counted from 1).
    """
    cases: list[JsonCase] = []
    seen: dict[str, int] = {}
    for index, line in enumerate(text.split("\n")):
        if line.strip(WHITESPACE) == "":
            continue
        number = index + 1
        case = _read_line(line, number)
        if case.id in seen:
            raise LugosConfigError(f"line {number}: id {case.id} already on line {seen[case.id]}")
        seen[case.id] = number
        cases.append(case)
    return tuple(cases)


def entry_to_json(entry: TrajectoryEntry) -> dict[str, JsonValue]:
    """Return `{ name, input }`, or `{ name, raw }` for arguments that are not JSON."""
    if entry.input is UNSET:
        return {"name": entry.name, "raw": entry.raw or ""}
    return {"name": entry.name, "input": entry.input}


def _expected_to_json(expected: Expected) -> dict[str, JsonValue]:
    out: dict[str, JsonValue] = {}
    if expected.output is not UNSET:
        out["output"] = expected.output
    if expected.trajectory is not None:
        out["trajectory"] = [entry_to_json(entry) for entry in expected.trajectory]
    return out


def _is_sequence(value: object) -> TypeGuard[tuple[object, ...] | list[object]]:
    return isinstance(value, (tuple, list))


def _is_dict(value: object) -> TypeGuard[dict[object, object]]:
    return isinstance(value, dict)


def _json_of(name: str, value: object) -> JsonValue:
    """Return a field's value as JSON data: a tuple is an array."""
    if value is None or isinstance(value, (bool, int, float, str)):
        return value
    if _is_sequence(value):
        return [_json_of(name, item) for item in value]
    if _is_dict(value) and all(isinstance(key, str) for key in value):
        return {str(key): _json_of(name, item) for key, item in value.items()}
    raise LugosConfigError(f"format_cases: field {name} is not JSON data")


def _same(raw: JsonValue, expected: Expected) -> bool:
    """Whether the line's `expected` reads as `expected`."""
    try:
        return _expected(raw) == expected
    except ValueError:
        return False


def case_to_json(case: EvalCase) -> dict[str, JsonValue]:
    """Return the JSON object of a case.

    A `JsonCase` keeps its line's members in their order, with its typed fields written over
    them. Another case writes `id`, `shouldAbstain`, the fields of its own class (camelCase,
    left out when None) and `expected`, in that order.
    """
    # A case of the application's own class has a declared field order, not an insertion order
    # (divergence D-11).
    typed: dict[str, JsonValue] = {"id": case.id}
    if case.should_abstain is not None:
        typed["shouldAbstain"] = case.should_abstain
    if isinstance(case, JsonCase):
        out = dict(case.fields)
        raw = out.get("expected", UNSET)
        if raw is not UNSET and case.expected is not None and _same(raw, case.expected):
            typed["expected"] = raw
    else:
        out = {}
        for field in dataclasses.fields(case):
            value: object = getattr(case, field.name)
            if field.name not in ("id", "should_abstain", "expected") and value is not None:
                head, *rest = field.name.split("_")
                typed[head + "".join(word.capitalize() for word in rest)] = _json_of(
                    field.name, value
                )
    if case.expected is not None and "expected" not in typed:
        typed["expected"] = _expected_to_json(case.expected)
    for key in _TYPED:
        if key not in typed:
            out.pop(key, None)
    out.update(typed)
    return out


def format_cases(cases: Sequence[EvalCase]) -> str:
    """Write `cases` as JSONL, one case per line, which `read_cases` reads back.

    The caller writes the text where it wants: this package touches no file system.
    """
    return "".join(json_text(case_to_json(case)) + "\n" for case in cases)
