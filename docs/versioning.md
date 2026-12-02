# Versioning and the public API

From 1.0.0 on, lugos follows [Semantic Versioning](https://semver.org/). This page says what the public API is, what each kind of change costs you, and how deprecations work. The design behind it is [ADR 0013](decisions/0013-one-point-zero.md).

## One version for every package

The 13 `@lugos/*` packages share one version and are released together. `@lugos/core` 1.4.0 goes with `@lugos/hitl` 1.4.0, and every `@lugos/*` dependency inside a release is pinned to that exact version. Upgrade them together.

## What the public API is

The public API of a package is what its `exports` entry points export (`@lugos/testing` has three: `.`, `./contracts` and `./deny-network`; every other package has one). It covers:

- the exported values and types, and every type they name;
- the shape of every event, stream part, error `code`, status and serialized state they expose, including `SerializedRunState` (a state saved by one 1.x release resumes in any later 1.x release);
- the cases of the contract suites in `@lugos/testing`, which your own adapters and stores pass;
- the documented behaviour toward each standard, at the versions [the standards table](standards.md) lists.

A module that no entry point exports is internal, even when its declarations appear in the `api/` type report. Importing a path inside `dist/` is not supported.

The `api/<package>.d.ts` files are the **type report**: every emitted declaration of each package. CI fails on any difference, so every change to the declarations is reviewed and comes with a changeset. The report also fails when an exported declaration names a type that its entry point does not export.

## What each change costs

| Change | Release |
|---|---|
| Removing or renaming an export, a field, an option or a contract case; narrowing an accepted input; changing a documented behaviour or a default; a new required option; a saved state that a newer release no longer resumes | **major** |
| Adding an export, an optional option or an optional field; **adding a member to a public union** (an `AgentEvent` type, a `ModelStreamPart` kind, an error `code`, a status); a new contract case for behaviour already documented; following a newer version of a pinned standard where the change only adds | **minor** |
| A fix that restores documented behaviour; documentation; internal modules | **patch** |

### Unions grow in minor releases

Events, stream parts, error codes and statuses are unions, and a minor release may add a member to any of them. Give every `switch` over a lugos union a default branch that does something sensible with a member you do not know, such as ignoring it or logging its `type`:

```ts
import type { AgentEvent } from '@lugos/core'

function describe(event: AgentEvent): string {
  switch (event.type) {
    case 'text.delta':
      return event.delta
    case 'run.finished':
      return `finished: ${event.stopReason}`
    default:
      return ''
  }
}
```

A `switch` that lists every member and has no default still compiles today, but a minor release can make it miss a member.

### Span attributes follow their conventions

`@lugos/otel` records attributes from the OpenTelemetry GenAI semantic conventions, which mark most of them *Development*. When a pinned version of those conventions renames or replaces a *Development* attribute, a minor release follows it and its changeset says so under a **Standards** heading. Attributes the conventions mark *Stable* change only in a major release.

## Deprecation

A deprecated export carries a `@deprecated` JSDoc tag naming its replacement, and a changeset announces it. It keeps working for at least one minor release, and only a major release removes it.

## Before 1.0

Releases before 1.0.0 (none was published) made no promise: breaking changes were allowed through a changeset. Each package's 1.0.0 changelog gathers them.
