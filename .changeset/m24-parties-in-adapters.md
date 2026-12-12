---
"@lugos/ag-ui": minor
"@lugos/elysia": minor
"@lugos/governance": minor
"@lugos/testing": minor
---

The parties of a run and the approver reach the adapters (M24 T4, ADR 0030, section 5).

- `@lugos/elysia`: the optional approvals hook `identify(actor, record, answer)` gives the `approver` and the `authorization` stored with an answer.
- `@lugos/ag-ui`: the interrupt of a held call has `metadata.lugos.held`.
- `@lugos/governance`: audit entries carry `parties`, `approver` and `authorization`, and a decision of `authorize` names its `requestId`. `encrypted` seals the parties, the approver and the authorization; `answeredBy` stays readable.
- `@lugos/testing`: **breaking for third-party stores.** `runStoreContract` checks that a run keeps its `parties`, and `approvalStoreContract` that an answer keeps its `approver` and its `authorization`. A store with one column per field must add them.
