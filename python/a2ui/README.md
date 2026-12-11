# lugos-a2ui (Python)

> **Status: pre-alpha, not on PyPI yet: this package installs from the repository.** Milestone M19, wave 4. The Python implementation of [`@lugos/a2ui`](https://github.com/belenos-org/lugos/blob/main/typescript/packages/a2ui/README.md): A2UI v1.0 surfaces from tool results, checked against the application's closed catalogue.

**Usage tests:** [python/a2ui/tests/usage/](https://github.com/belenos-org/lugos/tree/main/python/a2ui/tests/usage), one complete offline program per task: read a closed catalogue, describe properties with the schema subset, check a surface before rendering, let the model repair an invalid interface, and send only valid surfaces to the client.

## Purpose

Lets an agent show an interface as A2UI v1.0 messages, and guarantees that only messages valid against the application's own closed catalogue reach a renderer ([ADR 0006](https://github.com/belenos-org/lugos/blob/main/docs/decisions/0006-protocols-and-elysia.md), section 6; [ADR 0024](https://github.com/belenos-org/lugos/blob/main/docs/decisions/0024-python-protocol-ports.md), section 2). It depends on `lugos-core` only.

- **A closed catalogue.** `read_catalog` reads the catalogue the application ships as JSON; nothing is ever fetched. A catalogue outside the supported scope raises `LugosConfigError`, naming the place.
- **A validator that returns values.** `check_messages` returns the list of errors, empty when the payload is valid, and never raises, whatever the value. Each error is an `A2uiError` (`code`, `path`, `message`, `surface_id`), with the A2UI codes `VALIDATION_FAILED`, `UNALLOWED_PARENT` and `UNALLOWED_CHILD`, and `path` a JSON Pointer into the checked value. The texts are the reference's.
- **Invalid interfaces fail closed.** `a2ui_payload(catalog=…)` is the `output` validator of a tool: an invalid payload goes back to the model as `output_invalid`, with one issue per error, so it can repair it within `max_steps`. `a2ui_activity(catalog=…)` turns only valid payloads into AG-UI activity snapshots.

The recommended pattern is a fixed schema and a pure render: the model fills the application's own blocks, the tool's `execute` compiles them into one `createSurface`, and `a2ui_payload` checks the result.

### Supported scope

The reference's, unchanged. A payload is the `a2ui_operations` list of exactly one message: `version: "1.0"` and a `createSurface` holding a `surfaceId`, the catalogue's own `catalogId`, inline `components` and an optional `dataModel`.

- **Catalogue schemas** use only `type`, `const`, `enum`, `properties`, `required`, `additionalProperties`, `items`, `oneOf`, `$ref`, `description` and `title`. A `$ref` points into the document's own `$defs`, or to one of the common types `ComponentId`, `ChildList`, `DataBinding`, `DynamicString` and `Action` (`common_types.json#/$defs/<name>`). `functions` is empty, and no component is named `Surface`. Components are closed whatever their `additionalProperties`.
- **Implicit properties** of every component: `id`, `component`, `@accessibility` (`label`, `description`, `live`, `hidden`) and `@metadata.extensions`, whose keys are identifiers.
- **Integrity:** exactly one component with the id `root`, unique ids, every child reference resolved, every component reachable from `root`, no cycle, and `allowedParents` and `allowedChildren` respected.
- **Identifiers** are UAX #31 identifiers, `^[\p{XID_Start}_][\p{XID_Continue}]*$`, checked with `str.isidentifier()`: it applies the Unicode tables of the running Python, so a code point assigned in a later Unicode version than those is refused where the reference may accept it (divergence D-48).
- **JSON data:** `None`, strings, booleans, integers, finite floats, lists, and dictionaries with string keys. A value nested more than 64 levels deep, a self-referencing one, or anything else (a `datetime`, `math.inf`) is an error at its place; so is a value that would take the catalogue more than a bounded amount of schema work to check.

## Install

Not on PyPI yet: install it from the repository, with `lugos-core` from the same repository, so that every lugos package comes from the same code:

```sh
pip install lugos-a2ui@git+https://github.com/belenos-org/lugos#subdirectory=python/a2ui \
  lugos-core@git+https://github.com/belenos-org/lugos#subdirectory=python/core
```

It needs Python 3.11 or later.

## Example

A tool whose model fills paragraphs, a pure render into one surface, and the activity a client receives, offline with a scripted model from `lugos-testing`:

```python runnable
import asyncio

from lugos.a2ui import a2ui_activity, a2ui_payload, check_messages, read_catalog
from lugos.core import (
    Budget,
    FinishPart,
    FinishReason,
    TextDeltaPart,
    ToolCall,
    Valid,
    define_agent,
)
from lugos.testing import fake_model
from lugos.tools import ToolInputSchema, define_tool

# The application's closed catalogue: a JSON document it ships, never fetched.
catalog = read_catalog(
    document={
        "catalogId": "example.com:answers",
        "components": {
            "AnswerCard": {
                "allowedParents": ["Surface"],
                "allowedChildren": ["Paragraph"],
                "properties": {
                    "component": {"const": "AnswerCard"},
                    "children": {"$ref": "common_types.json#/$defs/ChildList"},
                },
                "required": ["component", "children"],
            },
            "Paragraph": {
                "allowedParents": ["AnswerCard"],
                "properties": {
                    "component": {"const": "Paragraph"},
                    "text": {"$ref": "common_types.json#/$defs/DynamicString"},
                },
                "required": ["component", "text"],
            },
        },
    }
)


# Fixed schema, pure render: the model fills blocks, the code builds the surface.
def render(block, _ctx):
    paragraphs = block["paragraphs"]
    ids = [f"p{i}" for i in range(len(paragraphs))]
    texts = [
        {"id": id, "component": "Paragraph", "text": text} for id, text in zip(ids, paragraphs)
    ]
    card = {"id": "root", "component": "AnswerCard", "children": ids}
    create = {
        "surfaceId": "answer",
        "catalogId": "example.com:answers",
        "components": [card, *texts],
    }
    return {"a2ui_operations": [{"version": "1.0", "createSurface": create}]}


show_answer = define_tool(
    name="show_answer",
    description="Shows the answer to the reader, one item per paragraph.",
    input=ToolInputSchema(
        schema={"type": "object", "properties": {"paragraphs": {"type": "array"}}},
        validate=lambda value: Valid(value=value),
    ),
    output=a2ui_payload(catalog=catalog),
    effect="read",
    execute=render,
)

model = fake_model(
    [
        [
            ToolCall(
                call_id="call-1", name="show_answer", input='{"paragraphs":["Opens at 8:00."]}'
            ),
            FinishPart(finish_reason=FinishReason(unified="tool-calls")),
        ],
        [TextDeltaPart(delta="Shown."), FinishPart(finish_reason=FinishReason(unified="stop"))],
    ]
)
agent = define_agent(name="reader", model=model, tools=[show_answer], budget=Budget(max_steps=3))


async def main() -> None:
    activities = a2ui_activity(catalog=catalog)
    async for event in agent.run("When does the harbour open?"):
        activity = activities(event)
        if activity:
            errors = check_messages(catalog=catalog, payload=activity.content["a2ui_operations"])
            assert (activity.message_id, errors) == ("a2ui-surface-call-1", [])
            print(activity.message_id, errors)  # a2ui-surface-call-1 []


asyncio.run(main())
```

## API surface

Everything public is listed in `lugos.a2ui.__all__`; the snapshot is [python/api/a2ui.pyi](https://github.com/belenos-org/lugos/blob/main/python/api/a2ui.pyi). The behaviour is the reference's: see [`@lugos/a2ui`](https://github.com/belenos-org/lugos/blob/main/typescript/packages/a2ui/README.md). Every function takes keyword arguments.

- `read_catalog(*, document)`: reads the application's catalogue, a JSON value, into a `Catalog`. Raises `LugosConfigError` (`config_invalid`), naming the place, for a missing or non-string `catalogId`, a component without its `component` constant or named `Surface`, a `$ref` outside the document other than to a supported common type, a keyword outside the supported subset, a non-empty `functions`, or `allowedParents` or `allowedChildren` naming an unknown component.
- `check_messages(*, catalog, payload)`: the `A2uiError`s of an `a2ui_operations` list, in the reference's order, empty when it is valid. Never raises: a value that cannot be read gives one error at `""`.
- `a2ui_payload(*, catalog)`: a validator of `{"a2ui_operations": [...]}` (a core `Validator`), for the `output` of `define_tool`. Each issue's message starts with the JSON Pointer of its place (`/` for the whole value).
- `a2ui_activity(*, catalog)`: the `activities` function of an AG-UI handler: a `ToolResultReported` of kind `value` with a valid output becomes `A2uiActivity(message_id="a2ui-surface-<call_id>", content={"a2ui_operations": [...]})`, whose `activity_type` is `"a2ui-surface"` and `replace` is `True`; any other event gives `None`.
- `Catalog` (`catalog_id`, `components`, `defs`) and `CatalogComponent` (`schema`, `allowed_parents`, `allowed_children`, tuples empty when the catalogue sets no rule): a catalogue as `read_catalog` returns it.
- `A2uiError` and `A2uiErrorCode`: one error of a payload, `surface_id` `None` when the payload names no surface, and its code.
- `A2uiPayload` and `A2uiActivity`: a tool output carrying a surface (a JSON object), and the activity snapshot carrying it to a client.

`a2ui_activity` follows the carrier convention of `@ag-ui/a2ui-middleware`, which is not normative. User actions come back from the client in the application's own requests; lugos does not interpret them.

## Non-goals

- No renderer: the client renders the surfaces.
- No open catalogue: a component, property or common type the catalogue does not declare is refused; write a closed catalogue for your application.
- No `updateComponents`, `updateDataModel`, `deleteSurface`, `callRendererFunction` or `agentFunctionResponse` messages, no per-component `@catalogId`, no `ChildList` templates and no function calls: one complete surface per payload.
- No dynamic generation pattern: the model fills the application's blocks, it does not write component trees.
- No default provider, no network call of its own and no telemetry.

## Licence

CeCILL-C, as the rest of lugos ([LICENSE](https://github.com/belenos-org/lugos/blob/main/python/a2ui/LICENSE), [LICENSE.fr](https://github.com/belenos-org/lugos/blob/main/python/a2ui/LICENSE.fr)).
