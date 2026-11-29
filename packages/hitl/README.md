# @lugos/hitl

> **Status: pre-alpha, not published.** The M2 API is in progress: this package exports nothing yet.

## Purpose

Persists approval requests so that a human can answer them days later, after a restart, and the interrupted run resumes once.

## Install

Not published yet. Once it is published:

```sh
bun add @lugos/hitl
```

## API surface

None yet. The API arrives with milestone M2.

## Non-goals

- No storage engine: the caller passes an `ApprovalStore` adapter; a memory store is provided for tests.
- No timers: an expired request is detected when it is read.
- No workflow suspension.
- No default provider, no network call of its own and no telemetry.

## Licence

CeCILL-C v1.0 (`CECILL-C`). See the repository's `LICENSE` file.
