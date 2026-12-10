# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""The shared A2UI fixtures, read in place from `conformance/`, and the errors in their JSON form.

The reference writes them (ADR 0024, section 7): `scripts/conformance/wave4/a2ui.ts` records what
its `checkMessages` returns for each payload, against the catalogue of its own tests.
"""

import json
from collections.abc import Mapping, Sequence
from pathlib import Path

from lugos.a2ui import A2uiError
from lugos.core import JsonValue

ROOT = Path(__file__).resolve().parents[4]
FIXTURES = ROOT / "conformance" / "fixtures" / "a2ui"
VENDORED = ROOT / "conformance" / "a2ui" / "validator_v1_0.json"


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


def error_json(error: A2uiError) -> JsonValue:
    """Return an error as the reference writes it: `surfaceId` left out when absent."""
    surface: dict[str, JsonValue] = (
        {} if error.surface_id is None else {"surfaceId": error.surface_id}
    )
    return {"code": error.code, **surface, "path": error.path, "message": error.message}


def errors_json(errors: Sequence[A2uiError]) -> list[JsonValue]:
    """Return errors as the fixtures record them, in order."""
    return [error_json(error) for error in errors]
