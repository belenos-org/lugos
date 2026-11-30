# @lugos/elysia

> **Status: pre-alpha, not published.** Milestone M3. The M3 API is in progress: this package exports nothing yet.

## Purpose

Mounts lugos agents in an Elysia application: an AG-UI run route and an approval queue, with answers written only through an AG-UI resume.

## Install

Not published yet. Once it is published:

```sh
bun add @lugos/elysia
```

## API surface

None yet. The API arrives with milestone M3.

## Non-goals

- No authentication or authorization policy: the caller's hooks decide who acts and who may answer.
- No storage engine: approvals go through the caller's `ApprovalStore`.
- No server of its own: the application owns the Elysia instance.
- No default provider, no network call of its own and no telemetry.

## Licence

CeCILL-C v1.0 (`CECILL-C`). See the repository's `LICENSE` file.
