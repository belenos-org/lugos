# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# Ports: packages/provider-http/test/acceptance/responses-schema.test.ts
"""FR-OR2: every Open Responses cassette checked against the pinned excerpt of the OpenAPI file.

The excerpt of the 2026-04-24 OpenAPI file is read in place, under the reference's test fixtures.
The check reads a few JSON Schema keywords and needs no validator.
"""

import json
import re
from collections.abc import Mapping, Sequence
from pathlib import Path

from lugos.core import JsonValue
from lugos.provider_http._transport.sse import SseParser
from lugos.testing import OfflineTestCase

from ..support.cassettes import CASSETTES

FIXTURE = CASSETTES.parent / "fixtures" / "open-responses-2026-04-24"

CHECKED = (
    "type",
    "required",
    "properties",
    "items",
    "enum",
    "const",
    "$ref",
    "allOf",
    "oneOf",
    "anyOf",
)
"""The keywords the check reads."""

NOT_CHECKED = (
    "additionalProperties",
    "default",
    "description",
    "discriminator",
    "example",
    "format",
    "maxItems",
    "maxLength",
    "maxProperties",
    "maximum",
    "minItems",
    "minLength",
    "minimum",
    "pattern",
    "title",
    "x-enumDescriptions",
    "x-openresponses-added-in",
    "x-unionDisplay",
    "x-unionTitle",
)
"""The keywords of the excerpt the check does not read: bounds, formats and documentation."""

MALFORMED = {
    "responses-invalid-json/001-post-v1-responses.json": [
        "event 1 (response.output_text.delta): data is not JSON",
    ],
    "responses-reasoning-text/002-post-v1-responses.json": [
        "request: body.input[1].content: expected null, got array",
    ],
}
"""Cassettes malformed or outside the schema on purpose, with the only problems found in them.

Their other events are checked like any other. The raw reasoning text sent back is the opt-in
`reasoning_text` extension.
"""

Schema = Mapping[str, JsonValue]


def schema_of(value: JsonValue) -> Schema:
    """Return `value` when it is an object, else an empty schema."""
    return value if isinstance(value, dict) else {}


def list_of(value: JsonValue) -> list[JsonValue]:
    """Return `value` when it is an array, else an empty list."""
    return value if isinstance(value, list) else []


def text(value: JsonValue) -> str:
    """Return the compact JSON text of `value`."""
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))


class Excerpt:
    """The excerpt: its schemas, the request body's schema, and each event type's schema."""

    def __init__(self) -> None:
        """Read the excerpt from the fixture."""
        root = schema_of(json.loads((FIXTURE / "openapi-excerpt.json").read_text("utf-8")))
        self.schemas = schema_of(schema_of(root.get("components")).get("schemas"))
        post = schema_of(schema_of(schema_of(root.get("paths")).get("/responses")).get("post"))
        content = schema_of(schema_of(post.get("requestBody")).get("content"))
        body = schema_of(schema_of(content.get("application/json")).get("schema"))
        answer = schema_of(schema_of(post.get("responses")).get("200"))
        stream = schema_of(
            schema_of(schema_of(answer.get("content")).get("text/event-stream")).get("schema")
        )
        self.body = self.resolve(body.get("$ref"))
        self.events: dict[str, Schema] = {}
        for entry in list_of(stream.get("oneOf")):
            schema = self.resolve(schema_of(entry).get("$ref"))
            kinds = list_of(schema_of(schema_of(schema.get("properties")).get("type")).get("enum"))
            self.events[str(kinds[0])] = schema

    def resolve(self, ref: JsonValue) -> Schema:
        """Return the schema a `$ref` names, or raise."""
        name = ref.replace("#/components/schemas/", "") if isinstance(ref, str) else ""
        schema = self.schemas.get(name)
        if not isinstance(schema, dict):
            raise LookupError(f"unresolved $ref {ref}")
        return schema


def type_of(value: JsonValue) -> str:
    """Return the JSON type of `value`, `integer` for a whole number."""
    if value is None:
        return "null"
    if isinstance(value, bool):
        return "boolean"
    if isinstance(value, int) or (isinstance(value, float) and value.is_integer()):
        return "integer"
    names = {float: "number", str: "string", list: "array", dict: "object"}
    return names[type(value)]


def has_type(value: JsonValue, kind: JsonValue) -> bool:
    """Return whether `value` has the JSON type `kind`; an integer is a number."""
    actual = type_of(value)
    return kind == actual or (kind == "number" and actual == "integer")


def same(a: JsonValue, b: JsonValue) -> bool:
    """Return whether two JSON values are equal, a boolean never equal to a number."""
    return type_of(a) == type_of(b) and a == b


def validate(excerpt: Excerpt, value: JsonValue, schema: Schema, path: str) -> list[str]:
    """Return the problems of `value` against `schema`, each naming the path of the field."""
    if "$ref" in schema:
        return validate(excerpt, value, excerpt.resolve(schema["$ref"]), path)
    problems: list[str] = []
    for nested in list_of(schema.get("allOf")):
        problems += validate(excerpt, value, schema_of(nested), path)
    for keyword in ("anyOf", "oneOf"):
        if keyword not in schema:
            continue
        branches = [
            validate(excerpt, value, schema_of(nested), path) for nested in list_of(schema[keyword])
        ]
        matched = sum(not found for found in branches)
        if keyword == "oneOf" and matched > 1:
            problems.append(f"{path}: matches {matched} oneOf branches")
        elif matched == 0:
            # Report the closest branch: one whose type matched, then the one with fewest problems.
            ranked = sorted(
                branches,
                key=lambda found: (any(p.startswith(f"{path}:") for p in found), len(found)),
            )
            problems += ranked[0] if ranked else [f"{path}: matches no {keyword} branch"]
    if "type" in schema:
        kinds = list_of(schema["type"]) if isinstance(schema["type"], list) else [schema["type"]]
        if not any(has_type(value, kind) for kind in kinds):
            expected = " or ".join(str(kind) for kind in kinds)
            return [*problems, f"{path}: expected {expected}, got {type_of(value)}"]
    allowed = list_of(schema.get("enum"))
    if "enum" in schema and not any(same(value, choice) for choice in allowed):
        problems.append(f"{path}: {text(value)} is not one of {text(allowed)}")
    if "const" in schema and not same(schema["const"], value):
        problems.append(f"{path}: {text(value)} is not {text(schema['const'])}")
    if isinstance(value, dict):
        for field in list_of(schema.get("required")):
            if isinstance(field, str) and field not in value:
                problems.append(f"{path}.{field}: required field missing")
        for field, nested in schema_of(schema.get("properties")).items():
            if field in value:
                problems += validate(excerpt, value[field], schema_of(nested), f"{path}.{field}")
    if isinstance(value, list) and "items" in schema:
        for index, item in enumerate(value):
            problems += validate(excerpt, item, schema_of(schema["items"]), f"{path}[{index}]")
    return problems


def response_cassettes() -> dict[str, JsonValue]:
    """Return every Open Responses cassette, by path relative to the cassettes folder."""
    found: dict[str, JsonValue] = {}
    for folder in sorted(CASSETTES.iterdir()):
        if folder.is_dir() and folder.name.startswith("responses-"):
            for path in sorted(folder.rglob("*.json")):
                found[path.relative_to(CASSETTES).as_posix()] = json.loads(path.read_text("utf-8"))
    return found


SLUG_PREFIXED = re.compile(r"^[a-z0-9_-]+:[a-z0-9_.-]+$")


def sse_of(body: str) -> list[tuple[str | None, str]]:
    """Return the server-sent events of a body: their `event` field and their `data` field.

    The parser names an event without an `event` field `message`, which no Open Responses event
    is: it is read as no event field.
    """
    events = SseParser().feed(body.encode())
    return [(None if event.type == "message" else event.type, event.data) for event in events]


def check_event(excerpt: Excerpt, index: int, event: str | None, data: str) -> list[str]:
    """Return the problems of one server-sent event, each naming the event and the field."""
    if data.strip() == "[DONE]":
        return []
    name = f"event {index} ({event or 'no event field'})"
    try:
        value: JsonValue = json.loads(data)
    except ValueError:
        return [f"{name}: data is not JSON"]
    problems: list[str] = []
    schema = None if event is None else excerpt.events.get(event)
    if schema is None and not SLUG_PREFIXED.match(event or ""):
        problems.append(f"{name}: not a standard or slug-prefixed event type")
    if schema_of(value).get("type") != event:
        problems.append(f"{name}: data.type is not the event type")
    if schema is not None:
        problems += [f"{name}: {p}" for p in validate(excerpt, value, schema, "data")]
    return problems


def check_cassette(excerpt: Excerpt, cassette: JsonValue) -> list[str]:
    """Return the problems of one cassette: its request body, then each event of its response."""
    request, response = schema_of(cassette).get("request"), schema_of(cassette).get("response")
    problems: list[str] = []
    body: JsonValue = json.loads(str(schema_of(request).get("body")))
    declared = schema_of(excerpt.body.get("properties"))
    for field in schema_of(body):
        if field not in declared:
            problems.append(f"request: body.{field} is not declared")
    problems += [f"request: {p}" for p in validate(excerpt, body, excerpt.body, "body")]
    headers = schema_of(schema_of(response).get("headers"))
    if str(headers.get("content-type")).startswith("text/event-stream"):
        events = sse_of(str(schema_of(response).get("body")))
        for index, (event, data) in enumerate(events):
            problems += check_event(excerpt, index, event, data)
    return problems


def keywords_of(schema: JsonValue, into: set[str]) -> set[str]:
    """Return the keywords used anywhere in a schema, its nested schemas included."""
    for keyword, value in schema_of(schema).items():
        into.add(keyword)
        if keyword == "properties":
            for nested in schema_of(value).values():
                keywords_of(nested, into)
        elif keyword in ("items", "additionalProperties"):
            keywords_of(value, into)
        elif keyword in ("allOf", "oneOf", "anyOf"):
            for nested in list_of(value):
                keywords_of(nested, into)
    return into


def refs_in(value: JsonValue) -> Sequence[str]:
    """Return every `#/components/schemas/…` reference in the text of `value`."""
    return re.findall(r'"(#/components/schemas/[^"]+)"', text(value))


class ResponsesSchemaTest(OfflineTestCase):
    """Open Responses cassettes and the pinned schema."""

    def test_cassettes_match_the_schema(self) -> None:
        """FR-OR2: given the schema excerpt, vendored as the transitive $ref closure of
        CreateResponseBody and the 24 streaming event schemas, with its source URL, the commit
        dce9ddb, the excerpt rule and the Apache-2.0 licence text; every Open Responses cassette;
        two planted events written in the test, one missing a required field of its schema and one
        with a field of the wrong JSON type, when the fixture check reads them, then every request
        body holds only declared top-level fields matching their schemas, every SSE event is
        standard or slug-prefixed with data.type equal to it and holds the required fields of its
        schemas with their types, and the two planted events fail, each naming the event and the
        field path
        """
        excerpt = Excerpt()

        # The fixture: its source, its rule, its licence, and a closed excerpt.
        source = (FIXTURE / "SOURCE.md").read_text("utf-8")
        self.assertIn("https://github.com/openresponses/openresponses", source)
        self.assertIn("dce9ddb", source)
        self.assertIn("Excerpt rule", source)
        self.assertIn("Apache License", Path(FIXTURE / "LICENSE").read_text("utf-8"))
        self.assertEqual(len(excerpt.events), 24)
        for ref in refs_in(dict(excerpt.schemas)):
            excerpt.resolve(ref)

        # Every keyword of the excerpt is either read or listed as not checked.
        used: set[str] = set()
        for schema in excerpt.schemas.values():
            keywords_of(schema, used)
        self.assertEqual(sorted(used - {*CHECKED, *NOT_CHECKED}), [])

        # Every Open Responses cassette.
        found = response_cassettes()
        self.assertGreater(len(found), 0)
        problems = {
            path: problems
            for path, cassette in found.items()
            if (problems := check_cassette(excerpt, cassette))
        }
        self.assertEqual(problems, MALFORMED)

        # Two planted events.
        missing = check_event(
            excerpt,
            0,
            "response.output_text.delta",
            text(
                {
                    "type": "response.output_text.delta",
                    "sequence_number": 3,
                    "item_id": "msg_1",
                    "output_index": 0,
                    "content_index": 0,
                }
            ),
        )
        self.assertEqual(
            missing,
            ["event 0 (response.output_text.delta): data.delta: required field missing"],
        )
        wrong_type = check_event(
            excerpt,
            0,
            "response.output_item.done",
            text(
                {
                    "type": "response.output_item.done",
                    "sequence_number": 9,
                    "output_index": 1,
                    "item": {
                        "type": "function_call",
                        "id": "fc_1",
                        "call_id": "call_1",
                        "name": "get_weather",
                        "arguments": {"city": "Paris"},
                        "status": "completed",
                    },
                }
            ),
        )
        self.assertEqual(
            wrong_type,
            [
                "event 0 (response.output_item.done): data.item.arguments: expected string, "
                "got object"
            ],
        )
