# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""The shared AG-UI fixtures, read in place from `conformance/`, and JSON narrowing.

The reference writes them (ADR 0024, section 7): `scripts/conformance/wave4/ag-ui.ts` maps every
run of the event fixtures with its `aguiEvents` and serves its `aguiHandler` over scripted agents;
`conformance/ag-ui/null-omission.json` is the official AG-UI fixture, vendored with its source.
"""

import json
from collections.abc import Mapping, Sequence
from pathlib import Path

from lugos.core import JsonValue

ROOT = Path(__file__).resolve().parents[4]
FIXTURES = ROOT / "conformance" / "fixtures" / "ag-ui"
NULL_OMISSION = ROOT / "conformance" / "ag-ui" / "null-omission.json"
STREAMS = ROOT / "conformance" / "out" / "python" / "ag-ui"


def read_json(path: Path) -> Mapping[str, JsonValue]:
    """Read a fixture file, a JSON object."""
    return as_object(json.loads(path.read_text("utf-8")))


def as_object(value: JsonValue) -> Mapping[str, JsonValue]:
    """Narrow a JSON value to an object, or fail the fixture."""
    if not isinstance(value, dict):
        raise AssertionError(f"expected a JSON object, got {value!r}")
    return value


def as_list(value: JsonValue) -> Sequence[JsonValue]:
    """Narrow a JSON value to an array, or fail the fixture."""
    if not isinstance(value, list):
        raise AssertionError(f"expected a JSON array, got {value!r}")
    return value


def as_str(value: JsonValue) -> str:
    """Narrow a JSON value to a string, or fail the fixture."""
    if not isinstance(value, str):
        raise AssertionError(f"expected a JSON string, got {value!r}")
    return value
