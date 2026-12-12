---
"@lugos/stores": minor
---

`openStores` keeps runs and approvals across restarts, without a dependency (M24, ADR 0030).

- `openStores({ app })` writes JSON files in the state folder of the user (`$XDG_STATE_HOME/<app>/lugos`, or `~/.local/state/<app>/lugos`); `openStores(storage)` takes `jsonStorage(folder)` or a `RecordStorage` of yours. It returns the run store and the approval store that `createApprovals` takes.
- Several processes of one machine can share a folder: one of those that resume a run wins, and one answer to a request is kept.
- `StoreBusy`, `StoreUnknownOutcome` and `StoreDamaged` say what is known when a store fails. `onDamaged` receives the records that a list left out, with the key and the revision that delete them.
