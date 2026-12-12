# Versioning and the public API

lugos follows [Semantic Versioning](https://semver.org/); the current releases are 0.9.x, which promise less than 1.0 will (see [Before 1.0](#before-10)). This page says what the public API is, what each kind of change costs you, and how deprecations work. The design behind it is [ADR 0013](decisions/0013-one-point-zero.md).

## One version for every package

The 17 `@lugos/*` packages share one version and are released together (13 are on npm since 0.9.0; `context`, `models`, `governance` and `stores` join at the next release). `@lugos/core` 1.4.0 goes with `@lugos/hitl` 1.4.0, and every `@lugos/*` dependency inside a release is pinned to that exact version. Upgrade them together.

## What the public API is

The public API of a package is what its `exports` entry points export (`@lugos/testing` has three: `.`, `./contracts` and `./deny-network`; every other package has one). It covers:

- the exported values and types, and every type they name;
- the shape of every event, stream part, error `code`, status and serialized state they expose, including `SerializedRunState` (a state saved by one 1.x release resumes in any later 1.x release);
- the cases of the contract suites in `@lugos/testing`, which your own adapters and stores pass;
- the documented behaviour toward each standard, at the versions [the standards table](standards.md) lists.

A saved state is not promised to resume in an earlier release: TypeScript 0.9.x, which predates image parts, file parts and tool content ([ADR 0025](decisions/0025-multimodal-message-parts.md)), does not read correctly a state that holds them, and Python 0.1.0 and Rust 0.1.1, which predate their port ([ADR 0026](decisions/0026-media-ports-python-rust.md)), refuse it.

A module that no entry point exports is internal, even when its declarations appear in the `typescript/api/` type report. Importing a path inside `dist/` is not supported.

The `typescript/api/<package>.d.ts` files are the **type report**: every emitted declaration of each package. CI fails on any difference, so every change to the declarations is reviewed and comes with a changeset. The report also fails when an exported declaration names a type that its entry point does not export.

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

The first published release is 0.9.0. Its public API is the one described above, the API 1.0.0 is meant to freeze, but 0.9 does not call it stable yet. Until 1.0.0, each change costs one level less than the table above says:

| Change | Release before 1.0.0 |
|---|---|
| A change the table calls **major** | **minor** (0.9.x to 0.10.0) |
| A change the table calls **minor** or **patch** | **patch** (0.9.0 to 0.9.1) |

So a dependency range such as `~0.9.0` (or `^0.9.0`, which is the same for 0.x versions) receives the additions and fixes of the 0.9 line and never a breaking change. Upgrading from 0.9.x to 0.10.0 may need code changes; its changelog says which. The deprecation rule applies from 0.9.0 on.

The repository's unpublished versions before 0.9.0 made no promise at all; the 0.9.0 changelog of each package gathers their changes.

## Python and Rust

The Python distributions (`lugos-*` on PyPI) and the Rust crates (`lugos-*` on crates.io) are independent implementations of the reference ([ADR 0023](decisions/0023-multi-language-release-policy.md)). Their numbers mean the following:

- **Their own version line until 1.0.** Each language has its own 0.y line until the three reach 1.0.0 together. Inside a language, every package shares one version. The table above applies to each language's own API, so a Python 0.2.0 says nothing about Rust or TypeScript.
- **A closed divergence is a change of the port.** When a port's behaviour moves to the reference's, the change is a minor release of that port before 1.0. The exception is a divergence whose row called the old behaviour a defect: that is a patch.
- **The tree is ahead of the registry between releases.** Right after a release, the tree moves to the next version's pre-release, `0.2.0.dev0` in Python and `0.2.0-dev` in Rust, so that the number of a published release never names code that has changed since; the release commit drops the suffix. Python's `lugos-*` requirements start at the distribution's own version (`>=0.2.0.dev0,<0.3`, then `>=0.2.0,<0.3`), so a package never accepts a sibling older than the code it imports (`scripts/lib/py-metadata.ts`); a Rust crate requires its siblings at the workspace version. `python/CHANGELOG.md` and `rust/CHANGELOG.md` list, per version, the pin, the parity counts and what changed, and the Rust release runs `cargo semver-checks` against the last release ([releasing](releasing.md#rust-cratesio)).
- **Deprecation in the ports.** A Python name to be removed first raises `DeprecationWarning` through `warnings.warn` (on 3.13 and later, `warnings.deprecated` of PEP 702 also tells the type checker), and a Rust item carries `#[deprecated(since = "0.y.z", note = "…")]`, for at least one minor release before it goes, as the reference's `@deprecated` does.
- **The reference they follow is a commit.** Each port release names the conformance pin it was tested against: a crate in `[package.metadata.lugos] reference`, a Python distribution in its `Conformance` project URL. [compatibility.md](compatibility.md) lists, for each language, the version, the pin, the reference entries ported and the divergences.
- **Data across languages.** Releases that follow the same pin read each other's run records and sealed stores.
- **Data written by a published release.** The current code of every language resumes the run records and opens the sealed stores that the published releases listed in [compatibility.md](compatibility.md) wrote: the data corpus, `conformance/corpus/`, keeps them, and the `interop` stage reads them at every commit. Data written by any other release is not promised before 1.0.
- **After 1.0**, the three languages share the minor version, so a minor release means the same reference features. Patches and majors stay per language.
