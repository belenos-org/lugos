# @lugos/a2ui

> **Status: pre-alpha. Version 0.9.0 is on npm; this repository's code is ahead of it.** Milestone M3: A2UI v1.0 surfaces from tool results, checked against a closed catalogue.

**Guide:** [Rendering an answer as an interface](https://github.com/belenos-org/lugos/blob/main/docs/guides/a2ui.md), a task-oriented walk-through with a complete program.

**Usage tests:** [packages/a2ui/test/usage/](https://github.com/belenos-org/lugos/tree/main/typescript/packages/a2ui/test/usage), one complete offline program per task: read a closed catalogue, describe properties with the schema subset, check a surface before rendering, let the model repair an invalid interface, and send only valid surfaces to the client.

## Purpose

`@lugos/a2ui` lets an agent show an interface as A2UI v1.0 messages, and guarantees that only messages valid against the application's own closed catalogue reach a renderer. It has no runtime dependency besides `@lugos/core`.

- **A closed catalogue.** `readCatalog` reads the catalogue the application ships as JSON; nothing is ever fetched. A catalogue outside the supported scope throws `LugosConfigError`, naming the place.
- **A validator that returns values.** `checkMessages` returns the list of errors, empty when the payload is valid, and never throws, whatever the value. Each error is `{ code, surfaceId?, path, message }`, with the A2UI codes `VALIDATION_FAILED`, `UNALLOWED_PARENT` and `UNALLOWED_CHILD`, and `path` a JSON Pointer into the checked value.
- **Invalid interfaces fail closed.** `a2uiPayload(catalog)` is the output schema of a tool: an invalid payload goes back to the model as `output_invalid`, with one issue per error, so it can repair it within `maxSteps`. `a2uiActivity(catalog)` turns only valid payloads into AG-UI activity snapshots.

The recommended pattern is a fixed schema and a pure render: the model fills the application's own blocks, the tool's `execute` compiles them into one `createSurface`, and `a2uiPayload` checks the result.

### Supported scope

A payload is the `a2ui_operations` list of exactly one message: `version: "1.0"` and a `createSurface` holding a `surfaceId`, the catalogue's own `catalogId`, inline `components` and an optional `dataModel`.

- **Catalogue schemas** use only `type`, `const`, `enum`, `properties`, `required`, `additionalProperties`, `items`, `oneOf`, `$ref`, `description` and `title`. A `$ref` points into the document's own `$defs`, or to one of the supported common types. `functions` is empty, and no component is named `Surface`. Components are closed whatever their `additionalProperties`; `allowedParents` and `allowedChildren` name components of the catalogue (`allowedParents` may also name `Surface`).
- **Common types** (`common_types.json#/$defs/<name>`): `ComponentId`; `ChildList` as an array; `DataBinding`, exactly `{ "@path": <string> }`; `DynamicString`, a string or a `DataBinding`; `Action` as an event, `{ event: { name, userMessage?, context? } }`, whose `context` values are strings, numbers, booleans or `DataBinding`s.
- **Implicit properties** of every component: `id`, `component`, `@accessibility` (`label`, `description`, `live`, `hidden`) and `@metadata.extensions`, whose keys are identifiers.
- **Integrity:** exactly one component with the id `root`, unique ids matching `^[\p{XID_Start}_][\p{XID_Continue}]*$`, every child reference resolved, every component reachable from `root`, no cycle, and `allowedParents` and `allowedChildren` respected.
- **Bounds:** a value nested more than 64 levels deep, or a self-referencing one, is an error; so is a value that would take the catalogue more than a bounded amount of schema work to check.

## Install

Version 0.9.0 is on npm:

```sh
bun add @lugos/a2ui
```

## Minimal example

A tool whose model fills paragraphs, a pure render into one surface, and the activity a client receives, offline with a scripted model from `@lugos/testing`:

```ts runnable
import { a2uiActivity, a2uiPayload, checkMessages, readCatalog } from '@lugos/a2ui'
import { defineAgent } from '@lugos/core'
import { fakeModel } from '@lugos/testing'
import { defineTool } from '@lugos/tools'
import { z } from 'zod'

// The application's closed catalogue: a JSON document it ships, never fetched.
const catalog = readCatalog({
  catalogId: 'example.com:answers',
  components: {
    AnswerCard: {
      allowedParents: ['Surface'],
      allowedChildren: ['Paragraph'],
      properties: {
        component: { const: 'AnswerCard' },
        children: { $ref: 'common_types.json#/$defs/ChildList' },
      },
      required: ['component', 'children'],
    },
    Paragraph: {
      allowedParents: ['AnswerCard'],
      properties: {
        component: { const: 'Paragraph' },
        text: { $ref: 'common_types.json#/$defs/DynamicString' },
      },
      required: ['component', 'text'],
    },
  },
})

// Fixed schema, pure render: the model fills blocks, the code builds the surface.
const render = (paragraphs: readonly string[]) => ({
  a2ui_operations: [
    {
      version: '1.0',
      createSurface: {
        surfaceId: 'answer',
        catalogId: 'example.com:answers',
        components: [
          { id: 'root', component: 'AnswerCard', children: paragraphs.map((_, i) => `p${i}`) },
          ...paragraphs.map((text, i) => ({ id: `p${i}`, component: 'Paragraph', text })),
        ],
      },
    },
  ],
})

const showAnswer = defineTool({
  name: 'show_answer',
  description: 'Shows the answer to the reader, one item per paragraph.',
  input: z.object({ paragraphs: z.array(z.string()).min(1) }),
  output: a2uiPayload(catalog),
  effect: 'read',
  execute: ({ paragraphs }) => render(paragraphs),
})

const call = { callId: 'call-1', name: 'show_answer', input: '{"paragraphs":["Opens at 8:00."]}' }
const model = fakeModel([
  [{ type: 'tool-call', ...call }, { type: 'finish', finishReason: { unified: 'tool-calls' } }],
  [{ type: 'text-delta', delta: 'Shown.' }, { type: 'finish', finishReason: { unified: 'stop' } }],
])
const agent = defineAgent({ name: 'reader', model, tools: [showAnswer], budget: { maxSteps: 3 } })

const activities = a2uiActivity(catalog)
for await (const event of agent.run('When does the harbour open?')) {
  const activity = activities(event)
  if (activity) {
    console.log(activity.messageId, checkMessages(catalog, activity.content.a2ui_operations))
    // a2ui-surface-call-1 []
  }
}
```

## API surface

| Export | What it does |
|---|---|
| `readCatalog(document)` | Reads the application's catalogue into a `Catalog`. Throws `LugosConfigError`, naming the place, for a missing or non-string `catalogId`, a component without its `component` constant or named `Surface`, a `$ref` outside the document other than to a supported common type, a keyword outside the supported subset, a non-empty `functions`, or `allowedParents` or `allowedChildren` naming an unknown component |
| `checkMessages(catalog, payload)` | The `A2uiError`s of an `a2ui_operations` list, empty when it is valid. Never throws |
| `a2uiPayload(catalog)` | A Standard Schema validator of `{ a2ui_operations: [...] }`, for a `defineTool` `output`. Each issue's message starts with the JSON Pointer of its place |
| `a2uiActivity(catalog)` | The `activities` function of an AG-UI handler: a `tool.result` of kind `value` with a valid `{ a2ui_operations }` output becomes `{ messageId: 'a2ui-surface-<callId>', activityType: 'a2ui-surface', content: { a2ui_operations }, replace: true }`; any other event, a tool content result (kind `content`) included, gives `undefined` |
| `Catalog`, `CatalogComponent` | A catalogue as `readCatalog` returns it |
| `A2uiError`, `A2uiErrorCode` | One error of a payload, and its code |
| `A2uiPayload`, `A2uiActivity` | A tool output carrying a surface, and the activity snapshot carrying it to a client |

`a2uiActivity` follows the carrier convention of `@ag-ui/a2ui-middleware`, which is not normative. User actions come back from the client in the application's own requests; lugos does not interpret them.

## Non-goals

- No renderer: the client renders the surfaces.
- No open catalogue: a component, property or common type the catalogue does not declare is refused. `readCatalog` refuses the official basic catalogue, which uses functions and common types outside this scope; write a closed catalogue for your application.
- No `updateComponents`, `updateDataModel`, `deleteSurface`, `callRendererFunction` or `agentFunctionResponse` messages, no per-component `@catalogId`, no `ChildList` templates and no function calls: one complete surface per payload.
- No dynamic generation pattern: the model fills the application's blocks, it does not write component trees.
- No default provider, no network call of its own and no telemetry.

## Licence

CeCILL-C v1.0 (`CECILL-C`). See the repository's `LICENSE` file.
