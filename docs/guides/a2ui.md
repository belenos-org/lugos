# Guide: show validated interfaces with `@lugos/a2ui`

This guide has an agent show a booking card, with a confirm button, instead of a paragraph of text: the model fills the application's own blocks, the code renders them into an A2UI surface, and only a surface valid against the application's closed catalogue ever reaches the page. The reference for every option is the [`@lugos/a2ui` README](../../typescript/packages/a2ui/README.md).

## The problem

The restaurant of the [ag-ui guide](ag-ui.md) wants its assistant to show a proposed booking as a card: the date, the time, the number of guests and a "Confirm" button. Letting the model write interface code is risky: it can invent components the page cannot render, nest them in ways the design forbids, or produce a tree that does not hold together. The page must only ever receive interfaces built from the components the restaurant designed.

A2UI v1.0 is an open format for agent-to-renderer interfaces: a `createSurface` message lists components, each with an id, a type from a catalogue, and properties. `@lugos/a2ui` reads the application's **closed catalogue**, checks payloads against it and against the **integrity rules** (one `root`, unique ids, resolved references, no cycle, allowed parents and children), and turns valid payloads into AG-UI activities. The recommended pattern is a fixed schema and a pure render: the model fills **blocks** (`date`, `time`, `guests`), your code compiles them into one surface, and the tool's output schema rejects anything invalid.

## A complete program

```ts runnable
import { a2uiActivity, a2uiPayload, readCatalog } from '@lugos/a2ui'
import { aguiHandler } from '@lugos/ag-ui'
import { defineAgent } from '@lugos/core'
import { fakeModel } from '@lugos/testing'
import { defineTool } from '@lugos/tools'
import { z } from 'zod'

// The restaurant's closed catalogue: a JSON document it ships with its page, never fetched.
const catalog = readCatalog({
  catalogId: 'restaurant.example:booking',
  components: {
    BookingCard: {
      allowedParents: ['Surface'],
      allowedChildren: ['Line', 'ConfirmButton'],
      properties: {
        component: { const: 'BookingCard' },
        title: { $ref: 'common_types.json#/$defs/DynamicString' },
        children: { $ref: 'common_types.json#/$defs/ChildList' },
      },
      required: ['component', 'title', 'children'],
    },
    Line: {
      allowedParents: ['BookingCard'],
      properties: {
        component: { const: 'Line' },
        label: { type: 'string' },
        text: { $ref: 'common_types.json#/$defs/DynamicString' },
      },
      required: ['component', 'label', 'text'],
    },
    ConfirmButton: {
      allowedParents: ['BookingCard'],
      properties: {
        component: { const: 'ConfirmButton' },
        label: { type: 'string' },
        action: { $ref: 'common_types.json#/$defs/Action' },
      },
      required: ['component', 'label', 'action'],
    },
  },
})

// The blocks the model fills, and a pure render into one surface.
const Booking = z.object({ date: z.string(), time: z.string(), guests: z.number().int().positive() })
const render = (booking: z.infer<typeof Booking>) => ({
  a2ui_operations: [
    {
      version: '1.0',
      createSurface: {
        surfaceId: 'booking',
        catalogId: 'restaurant.example:booking',
        components: [
          { id: 'root', component: 'BookingCard', title: 'Your booking', children: ['date', 'time', 'guests', 'confirm'] },
          { id: 'date', component: 'Line', label: 'Date', text: booking.date },
          { id: 'time', component: 'Line', label: 'Time', text: booking.time },
          { id: 'guests', component: 'Line', label: 'Guests', text: String(booking.guests) },
          {
            id: 'confirm',
            component: 'ConfirmButton',
            label: 'Confirm',
            action: { event: { name: 'confirm_booking', context: { time: booking.time, guests: booking.guests } } },
          },
        ],
      },
    },
  ],
})

const showBooking = defineTool({
  name: 'show_booking',
  description: 'Show a proposed booking to the visitor as a card with a confirm button.',
  input: Booking,
  output: a2uiPayload(catalog), // an invalid surface goes back to the model as output_invalid
  effect: 'read',
  execute: (booking) => render(booking),
})

const agent = defineAgent({
  name: 'bookings',
  instructions: 'Propose a booking with show_booking, then say one short sentence.',
  model: fakeModel([
    [
      { type: 'tool-call', callId: 'call-1', name: 'show_booking', input: '{"date":"2026-06-01","time":"20:00","guests":2}' },
      { type: 'finish', finishReason: { unified: 'tool-calls' } },
    ],
    [
      { type: 'text-delta', delta: 'Here is your booking; press Confirm to book it.' },
      { type: 'finish', finishReason: { unified: 'stop' } },
    ],
  ]),
  tools: [showBooking],
  budget: { maxSteps: 3 },
})

// Served over AG-UI: each valid surface becomes an ACTIVITY_SNAPSHOT for the page to render.
const handle = aguiHandler({
  agent,
  start: () => ({ input: 'A table for two on June 1st at 8 pm.' }),
  activities: a2uiActivity(catalog),
})
const response = await handle(
  new Request('http://localhost/agents/bookings/runs', {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'text/event-stream' },
    body: JSON.stringify({ threadId: 't1', runId: 'r1', messages: [], tools: [], context: [] }),
  }),
)
const events = (await response.text())
  .split('\n\n')
  .filter((frame) => frame.startsWith('data: '))
  .map((frame): { type: string; [key: string]: unknown } => JSON.parse(frame.slice('data: '.length)))
const snapshot = events.find((event) => event.type === 'ACTIVITY_SNAPSHOT')
console.log(snapshot?.messageId, snapshot?.activityType) // 'a2ui-surface-call-1' 'a2ui-surface'
if (snapshot === undefined) throw new Error('the page must receive the booking card')
```

## The steps

1. **The catalogue.** `readCatalog` reads the catalogue your page ships as JSON. Each component lists its properties with a small JSON Schema subset, the components it may sit in (`allowedParents`, where `Surface` means the top) and those it may hold (`allowedChildren`). Shared shapes come from A2UI's common types: `ChildList`, `DynamicString`, `Action`. A catalogue outside the supported scope throws `LugosConfigError` at start-up, naming the place.
2. **Blocks, not components.** The model never writes the component tree. It fills `Booking`, a schema of your own with three fields, which the tool validates like any input. The model sees a simple form; the design stays in your code.
3. **The render.** `render` is a pure function from blocks to one `createSurface`, with exactly one component whose id is `root`. The button's `action` is an event with a name and a context: when the visitor presses it, the page sends that event back in your own request, which your server interprets (for example by starting the booking run of the [ag-ui guide](ag-ui.md)). lugos does not interpret user actions.
4. **The output schema.** `a2uiPayload(catalog)` is a Standard Schema validator used as the tool's `output`. A payload that breaks the catalogue or the integrity rules never becomes a value: the model receives an `output_invalid` tool error with one issue per error, each starting with the JSON Pointer of its place, and may repair it within `maxSteps`.
5. **The activity.** `a2uiActivity(catalog)` is an `activities` function for `aguiHandler`: a valid surface in a tool result becomes an `ACTIVITY_SNAPSHOT` with `activityType: 'a2ui-surface'`, emitted right after that tool result. Anything else, including an invalid payload, gives nothing: an invalid interface never reaches a renderer.
6. **Text alongside.** The run still ends with text. The page renders the card from the activity and the sentence from the text messages.

### In Python

[`lugos-a2ui`](../../python/a2ui/README.md) (`lugos.a2ui`, wave 4) holds the same checks, with the same error codes, places and messages: `read_catalog(document=...)`, `check_messages(catalog=..., payload=...)`, `a2ui_payload(catalog=...)`, a synchronous validator used as a `define_tool` output, and `a2ui_activity(catalog=...)`, the `activities` function of `lugos.ag_ui`'s handler and router. A payload and a catalogue are JSON values (`dict`, `list`, `str`, numbers, `bool`, `None`). One difference: identifiers are checked with `str.isidentifier()`, so a code point assigned in a later Unicode version than the running Python's is refused where the reference may accept it (divergence [D-48](../../conformance/divergences.md)).

## Failure cases

```ts runnable
import { checkMessages, readCatalog } from '@lugos/a2ui'
import { LugosConfigError } from '@lugos/core'

const catalog = readCatalog({
  catalogId: 'restaurant.example:booking',
  components: {
    BookingCard: {
      allowedParents: ['Surface'],
      allowedChildren: ['Line'],
      properties: { component: { const: 'BookingCard' }, children: { $ref: 'common_types.json#/$defs/ChildList' } },
      required: ['component', 'children'],
    },
    Line: {
      allowedParents: ['BookingCard'],
      properties: { component: { const: 'Line' }, text: { type: 'string' } },
      required: ['component', 'text'],
    },
  },
})
const surface = (components: unknown[]) => [
  { version: '1.0', createSurface: { surfaceId: 's', catalogId: 'restaurant.example:booking', components } },
]

// Valid: no errors.
console.log(checkMessages(catalog, surface([{ id: 'root', component: 'BookingCard', children: [] }]))) // []

// A component the catalogue does not declare, a missing child, and a Line at the top.
for (const components of [
  [{ id: 'root', component: 'Script', code: 'alert(1)' }],
  [{ id: 'root', component: 'BookingCard', children: ['ghost'] }],
  [{ id: 'root', component: 'Line', text: 'Hello' }],
]) {
  console.log(checkMessages(catalog, surface(components)).map((error) => error.code))
  // [ 'VALIDATION_FAILED' ], then [ 'VALIDATION_FAILED' ], then [ 'UNALLOWED_PARENT' ]
}

// checkMessages never throws, whatever the value.
console.log(checkMessages(catalog, 'not a payload').length > 0) // true

// A catalogue outside the supported scope is refused at start-up.
try {
  readCatalog({
    catalogId: 'x',
    components: { Line: { properties: { component: { const: 'Line' }, text: { type: 'string', minLength: 1 } } } },
  })
} catch (error) {
  console.log(error instanceof LugosConfigError) // true: minLength is not in the supported subset
}
```

- **`VALIDATION_FAILED`**: a component, property or common type the catalogue does not declare, a property of the wrong shape, a missing or duplicate `root`, an unresolved child, an unreachable component or a cycle.
- **`UNALLOWED_PARENT`** and **`UNALLOWED_CHILD`**: a component placed where its `allowedParents` or its parent's `allowedChildren` forbid it.
- **In a tool's output**, any such error makes the tool call return an `output_invalid` tool error instead of a value; the model may repair it, and the run ends with `max_steps` if it never does. No activity is emitted for it.
- **Bounds**: a value nested more than 64 levels deep, a self-referencing value, or a payload that would take too much schema work to check, is an error, never a hang.
- **`LugosConfigError`** from `readCatalog`: a keyword outside the supported subset, a `$ref` outside the document other than to a supported common type, a non-empty `functions`, a component named `Surface`, or `allowedParents` and `allowedChildren` naming an unknown component.
- **Scope**: one complete `createSurface` per payload. Updates, deletions and renderer functions are not supported: send a new complete surface instead, which the activity replaces (`replace: true`).

## Next guide

The handler of the last two guides takes a `Request` and returns a `Response`. The [elysia guide](elysia.md) mounts agents, approvals and the approval queue on an Elysia server in one plugin.
