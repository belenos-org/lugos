# @lugos/otel

> **Status: pre-alpha, not published.** Milestone M6 is in progress: this package exports nothing yet.

## Purpose

Records OpenTelemetry spans of lugos runs, following the GenAI semantic conventions `v0.1.0`: a traced agent wraps any agent and derives its spans from the run's events, with the tracer the application supplies. Nothing is traced without it, and message content is off by default ([ADR 0010](../../docs/decisions/0010-mcp-client-and-otel.md)).

## Install

Not published yet. Once it is published:

```sh
bun add @lugos/otel @opentelemetry/api
```

## API surface

None yet. The API arrives with milestone M6.

## Non-goals

- No exporter, no global tracer provider, no environment read: the application supplies its tracer.
- No metrics and no log events.
- No telemetry of lugos's own: spans go only to the caller's tracer.

## Licence

CeCILL-C v1.0 (`CECILL-C`). See the repository's `LICENSE` file.
