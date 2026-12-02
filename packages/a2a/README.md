# @lugos/a2a

> **Status: pre-alpha, not published.** Milestone M7 is in progress: this package exports nothing yet.

## Purpose

Uses a remote A2A 1.0 agent from a lugos agent, through the official A2A JavaScript SDK over JSON-RPC: the remote agent becomes one lugos tool, a completed remote task becomes the tool's value, and a remote task in `INPUT_REQUIRED` becomes a lugos interrupt answered by a resume ([ADR 0011](../../docs/decisions/0011-open-responses-and-a2a.md)).

## Install

Not published yet. Once it is published:

```sh
bun add @lugos/a2a
```

## API surface

None yet. The API arrives with milestone M7.

## Non-goals

- No default agent, no default `fetch`, no environment read: the caller passes the URL and the `fetch`.
- No HTTP+JSON or gRPC binding, no streaming, polling or push notifications, no signed or extended cards.
- No telemetry.

## Licence

CeCILL-C v1.0 (`CECILL-C`). See the repository's `LICENSE` file.
