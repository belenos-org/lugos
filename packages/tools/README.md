# @lugos/tools

> **Status: pre-alpha, not published.** The M2 API is in progress: this package exports nothing yet.

## Purpose

Defines a tool from a schema once: the model sees its JSON Schema, its input and output are validated, and each tool call is bounded in time and result size.

## Install

Not published yet. Once it is published:

```sh
bun add @lugos/tools
```

## API surface

None yet. The API arrives with milestone M2.

## Non-goals

- No schema library of its own: any Standard Schema that also implements Standard JSON Schema works.
- No retries of tool calls: a tool that fails returns an error result to the model.
- No default provider, no network call of its own and no telemetry.

## Licence

CeCILL-C v1.0 (`CECILL-C`). See the repository's `LICENSE` file.
