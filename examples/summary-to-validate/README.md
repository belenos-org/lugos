# Summary to validate

An agent drafts the summary of an article and asks to publish it. Publishing has the effect `write` and needs approval, so the run stops on an interrupt. An editor answers from an A2UI approval surface: approve as written, approve with an edited summary, or deny with a reason. The answer resumes the run. Everything runs offline (FR-E3).

## What it holds

- **`catalog.ts`**: the closed A2UI catalogue, read with `readCatalog`. It has an `ApprovalCard` root holding `Text`, `TextField` (a `label` and a `value` bound to the data model) and `Button` (a `label` and an event `action`) components, and no function.
- **`surface.ts`**: the approval surface and its actions.
  - `approvalSurface(record)` is a pure render: it compiles an approval record into one `createSurface`. A `TextField` is bound to `/summary`, which holds the drafted summary, and another to `/reason`. The Approve button's action context holds the `requestId` and `{ "@path": "/summary" }`; the Deny button's holds the `requestId` and `{ "@path": "/reason" }`.
  - `entryForAction(action)` maps an action, with its bindings resolved by the renderer, to an AG-UI resume entry: `{ answer: 'approved', input: { summary } }` or `{ answer: 'denied', reason }`. Any other action maps to nothing.
- **`app.ts`**: the application.
  - `summaryAgent({ model, publish })` has one tool, `publishSummary`, which calls the caller's `publish` once approved.
  - `summaryApp({ agent, store, clock, roleOf })` is the Elysia app: `lugos({ agents, start, approvals, activities })`. Only the `editor` role may answer, each request is assigned to `editor` for seven days, and `roleOf` is the application's session. A new run without a session gets 401 before anything runs: when a run interrupts, the plugin resolves the actor of the request that raised it, and records nothing for an anonymous one. `approvalActivity` sends the surface of each interrupt to the client as an A2UI activity, once it passes `checkMessages`.

The caller passes every adapter: the model, the approval store, the clock, the session and the publisher.

## The flow

1. The client asks for a summary. The run ends with an `interrupt` outcome whose interrupt has `metadata.lugos.effect: 'write'`, and an `ACTIVITY_SNAPSHOT` carries the approval surface.
2. The editor edits the summary and presses Approve, or writes a reason and presses Deny. The application maps the action with `entryForAction` and sends it as a resume: through the client (`buildResumeArray`), or as a raw `RunAgentInput` days later. The editor's queue, `GET /approvals`, lists the pending records, and `approvalSurface(record)` renders the same surface from each.
3. The server checks who answers and resumes the run. An answer after the time to live resumes it as denied, and the model receives `expired`.

The test restarts the server between steps 1 and 2: the approval store is read back from its JSON text (`memoryApprovalStore.fromJSON`), so a run survives a restart. The server's clock is fixed at 2200-01-01, because the client compares `expiresAt` with the real time.

## Run it

```sh
bun test examples/summary-to-validate   # FR-E3, and FR-UI6 over both examples' render
```
