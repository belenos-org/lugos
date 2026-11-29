# @lugos/core

> **Status: pre-alpha, not published.** This package is a placeholder that sets up the workspace, type-checking and tests. The agent loop arrives in milestone M1.

## Purpose

`@lugos/core` will hold agents, the tool loop, budgets, cancellation, middleware decisions and the typed event stream. It depends only on interfaces it owns and uses only Web-standard APIs (`fetch`, `ReadableStream`, `AbortSignal`, `TextDecoder`, `crypto.subtle`), so it runs on Bun, Node and any other Web-standard runtime.

## Install

Not published yet. Once it is published:

```sh
bun add @lugos/core
```

## Minimal example

```ts
import { packageName } from '@lugos/core'

console.log(packageName) // '@lugos/core'
```

## API surface

| Export | Kind | Description |
|---|---|---|
| `packageName` | `'@lugos/core'` constant | The npm name of the package. A placeholder until the M1 API exists. |

## Non-goals

- No `node:*` imports and no runtime-specific globals. Runtime-specific code belongs in adapters.
- No default provider, no default model and no network call of its own.
- No telemetry.
- No business rules: lugos provides mechanisms, and applications decide policies.

## Licence

CeCILL-C v1.0 (`CECILL-C`). See the repository's `LICENSE` file.
