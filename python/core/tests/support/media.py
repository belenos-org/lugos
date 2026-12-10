# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""The media parts of the core's tests (`packages/core/test/support/media.ts`).

Also the reading of the part lists of `conformance/fixtures/media/`, which hold what the types
refuse.
"""

import dataclasses
import json
from pathlib import Path
from typing import TypeGuard

from lugos.core import ContentPart, FilePart, ImagePart, JsonValue, TextPart

MEDIA = Path(__file__).resolve().parents[4] / "conformance" / "fixtures" / "media"

PNG_DATA = (
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJ"
    "RU5ErkJggg=="
)
"""A real 1 by 1 PNG, base64-encoded."""

PNG = ImagePart(media_type="image/png", data=PNG_DATA)


def fixture(name: str) -> dict[str, JsonValue]:
    """Return a fixture file of `conformance/fixtures/media/`."""
    value: JsonValue = json.loads((MEDIA / name).read_text("utf-8"))
    assert isinstance(value, dict)
    return value


@dataclasses.dataclass(frozen=True, slots=True)
class Foreign:
    """A part of a type lugos does not know, such as `audio`."""

    type: str


def _given(value: object) -> TypeGuard[ContentPart]:
    """Take any value as a part, as the reference's tests do with untyped data on purpose."""
    return True


def _snake(key: str) -> str:
    return "".join(f"_{each.lower()}" if each.isupper() else each for each in key)


def loose_part(value: JsonValue) -> ContentPart:
    """Return a fixture's part as Python holds it, its fields set as given, even of a wrong type.

    A text, image or file part is an instance of its class whose fields hold the JSON values; a
    part of another type is a `Foreign` part.
    """
    assert isinstance(value, dict)
    kind = value.get("type")
    blank = {"text": TextPart(text=""), "image": ImagePart(media_type="image/png")}.get(
        str(kind), FilePart(media_type="application/pdf")
    )
    part: object = blank if kind in ("text", "image", "file") else Foreign(type=str(kind))
    if isinstance(part, (TextPart, ImagePart, FilePart)):
        for key, item in value.items():
            if key != "type":
                object.__setattr__(part, _snake(key), item)
    assert _given(part)
    return part


def loose_parts(value: JsonValue) -> list[ContentPart]:
    """Return a fixture's list of parts, each as `loose_part` gives it."""
    assert isinstance(value, list)
    return [loose_part(each) for each in value]
