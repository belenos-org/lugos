# @lugos/ag-ui

> **Status: pre-alpha, not published.** Milestone M3. The M3 API is in progress: this package exports nothing yet.

## Purpose

Streams a lugos run to any AG-UI client: a pure mapping of the run's events to AG-UI events, Server-Sent Events framing and a request handler for any Web-standard server.

## Install

Not published yet. Once it is published:

```sh
bun add @lugos/ag-ui
```

## API surface

None yet. The API arrives with milestone M3.

## Non-goals

- No server and no framework binding: the handler takes a `Request` and returns a `Response`.
- No keep-alive timer and no protocol-buffer encoding.
- No business policy: who may start or resume a run is decided by the caller's hooks.
- No default provider, no network call of its own and no telemetry.

## Licence

CeCILL-C v1.0 (`CECILL-C`). See the repository's `LICENSE` file.
