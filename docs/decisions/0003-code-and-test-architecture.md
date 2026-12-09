# ADR 0003 — Code and test architecture

- **Status:** Accepted by the maintainer on 2026-11-29 at 22:08 (proposed and revised after two independent reviews the same day)
- **Decider:** Jonathan Mercier (maintainer)
- **Applies to:** every package, from M1 onward. [ADR 0002](0002-core-runtime-and-provider-contract.md) defines *what* the M1 packages do; this ADR defines *how* their code and tests are organised.
- **Sources:** the ports-and-adapters architecture (A. Cockburn, 2005); the dependency rule of clean architecture (R. C. Martin, 2012); "functional core, imperative shell" (G. Bernhardt, 2012) and protocol libraries written without I/O ("sans-I/O"); outside-in, double-loop test-driven development (S. Freeman and N. Pryce, 2009); behaviour-driven development (D. North, 2006); contract tests for adapters (J. B. Rainsberger); testing behaviour rather than implementation (I. Cooper, 2017); the ubiquitous language and value objects of domain-driven design (E. Evans, 2003).

## Context

lugos is a library whose value lies in predictability: deterministic runs, budgets that cannot be bypassed, interrupts that resume identically in another process. These properties are hard to obtain when the agent loop mixes decisions with I/O, timers and promises. They are easy to obtain when the decisions are pure functions over data.

The AGENTS.md contract already fixes ports and adapters *between* packages (`dependency-graph.json`, `scripts/check-deps.ts`). Nothing yet fixes the structure *inside* a package, how tests map to the Given/When/Then criteria, or how a third-party adapter proves that it honours a port.

Each practice below was kept only if it serves a promise of lugos at a cost the project can carry. Practices that add a dependency or a ceremony with no demonstrated return were rejected.

## Decisions

### 1. Hexagonal at two levels, with the dependency rule enforced

- **Between packages:** unchanged (ADR 0001, section 7). The core owns the ports; providers, stores and protocols are adapters; the caller's application is the composition root. There is no dependency-injection container: dependencies are passed as arguments to factory functions.
- **Inside a package:** source files live in **layers**, declared per package in `dependency-graph.json` from the innermost outward. A file may import only from its own layer or from an inner one. Dependencies point inward.

  | Package | Layers (inner → outer) |
  |---|---|
  | `@lugos/core` | `domain` → `ports` → `runtime` |
  | `@lugos/provider-openai-compatible` | `mapping` → `transport` |

  - `core/src/domain/`: pure, synchronous, deterministic code, and **every data type**: events, messages, `ModelRequest`, `ModelStreamPart`, decisions, `Usage`, `Budget` (~~`Money`~~, removed by the [ADR 0002, amendment of 2026-11-30](0002-core-runtime-and-provider-contract.md#amendment-2026-11-30-budget-reduced-to-a-mechanism)), the errors (`LugosError` and its subclasses); the run state machine (section 2); serialization of the run state; the fold that derives a `RunResult` from events.
  - `core/src/ports/`: **the interfaces** whose implementations the caller supplies: `ModelPort`, `EmbeddingPort`, `TranscriptionPort`, `Clock`, `IdGen`, `Tool` and `Middleware`. Types only; they may refer to domain types.
  - `core/src/runtime/`: the imperative shell. It drives the state machine and runs **every caller-supplied function**: ports, middleware hooks, tools, `needsApproval` predicates and Standard Schema validators (which may be asynchronous). It handles `AbortSignal` and concurrency, and implements `RunHandle`.
  - `provider/src/mapping/`: pure translation between lugos types and the wire format (request bodies, SSE chunks to stream parts, error envelopes, retry delays).
  - `provider/src/transport/`: `fetch`, SSE reading, retries and sleeping.
  - **Entry points** are the files directly under `src/` that the package's `exports` map points to (in source form): `index.ts`, plus subpath entries such as `contracts.ts` and `deny-network.ts` in `@lugos/testing`. Entry points may import any layer. Any other file directly under `src/` is a violation: every file belongs to a layer or is an entry point.
- **Purity of inner layers.** Files in `core/src/domain/` and `provider/src/mapping/` contain none of these identifiers, matched as whole identifiers (so `UpdateDate` is allowed): `async`, `await`, `Promise`, `fetch`, `setTimeout`, `setInterval`, `queueMicrotask`, `Date`, `performance`, `crypto` and `globalThis`; nor the member access `Math.random`. Time, ids and randomness enter as plain values. A field named `fetch` or a `Promise` type is also refused, on purpose: inner layers are synchronous.
- **Enforcement.** `scripts/check-deps.ts` checks layers and purity. It works on tokens from a small in-repository lexer that recognises comments, strings, template literals with nested `${}` and regular-expression literals. Text inside them is ignored, but the specifiers of real `import`, `export … from` and `import()` statements are still read. This also closes the M0 review finding that the import scanner read comments. The TypeScript compiler API is not used: whether TypeScript 7 still exposes it is unverified, and the check would then depend on it.
- **Tests at the public seam.** Files under `test/acceptance/` reach their own package only through its entry points, by relative path (so that coverage measures the sources and not `dist`), and other workspace packages only by name, along the edges allowed for tests. `check-deps.ts` enforces this.

### 2. Functional core, imperative shell: the agent loop is a pure state machine

- **Shape.** The core exposes internally

  ```ts
  transition(state: RunState, input: LoopInput): { state: RunState; commands: readonly Command[] }
  ```

  - **Inputs** are facts that happened: the run started (with its id and time), a model stream part arrived, a model call ended or failed, a tool call settled, a middleware decision returned, an approval predicate or a validator answered, the run was aborted, approvals were supplied on resume.
  - **Commands** are requests to the shell: emit an event, call the model with a request, run a batch of tool calls, consult a middleware hook, finish.
  - The word *command* is used because *effect* already names what a tool does (`read`, `write`, `external`).
  - The shell executes the commands, feeds their outcomes back as inputs, and stops after a terminal event. Values from `Clock` and `IdGen` enter through inputs, never by calls from the domain.
- **Why.** Every rule of ADR 0002 that carries risk becomes a pure function, testable without promises or fakes:
  - budget gating before a call and charging after it (section 3);
  - the per-hook outcome table (section 5);
  - event order and the single terminal event (section 2);
  - `SerializedRunState`, which is a versioned projection of `RunState`. Resuming means restoring that state and feeding the approvals, so the equivalence of invariant 5 follows from determinism instead of from a second code path.
- **Results derive from events.** `RunResult` is computed by folding the emitted events (design principle "events first"), so the result can never disagree with the stream.
- **What stays in the shell:** concurrency (`maxParallelTools`), `AbortSignal` propagation, discarding late tool results, and the single-consumer rules of `RunHandle`. These are covered by acceptance tests.

### 3. A small domain model, named once

- **Ubiquitous language.** [`docs/context/glossary.md`](../context/glossary.md) defines each term once (run, step, model call, tool call, decision, interrupt, budget, usage, stop reason…). Code, tests, events and documentation use those words and no synonyms.
- **Value objects.** `Usage` and `Budget` are immutable data with pure functions that keep their invariants: non-negative integer token counts (a reported count that is not one is replaced by its worst case), and an `estimated` flag that survives addition. ~~`Money` and `PriceTable`, with amounts in one currency,~~ were removed by the [ADR 0002, amendment of 2026-11-30](0002-core-runtime-and-provider-contract.md#amendment-2026-11-30-budget-reduced-to-a-mechanism).
- **Not adopted:** entities, aggregates, repositories and a domain-event bus. The core has no persistence and no identity lifecycle beyond a run, so these patterns would add code without protecting an invariant.

### 4. Clean-code rules for the public API

- **Plain functions and structural types.** Extension is by implementing an interface or passing a function, never by subclassing. Public data types are `readonly`, and everything that crosses a boundary (events, run state, errors) is JSON-safe.
- **Expected outcomes are values.** Stop reasons, error tool results and `run.error` describe things that happen in normal use. Exceptions are reserved for programming and configuration mistakes (`LugosConfigError`) and for adapter failures, which the shell turns into values at the port boundary. All lugos errors share a base `LugosError` with a stable `code`.
- **One concept per module**, named after the glossary. No `utils` or `helpers` modules, and no barrel file other than `src/index.ts`.
- **Narrow public surface.** Only what `src/index.ts` exports is public; the API snapshot (ADR 0002, section 10) makes any change visible in review.

### 5. Test architecture: outside-in TDD, with BDD criteria as executable specifications

- **Double loop.** Each Given/When/Then criterion of a milestone specification gets **one acceptance test**, written first and observed red. It goes through the package's public entry point only. Inner unit tests then drive the code that makes it pass.
- **Naming.** An acceptance test's name starts with the criterion ID followed by a colon, and reads as the criterion, for example `FR-B1: given 60 of 100 output tokens used, when the next request is built, then its maxOutputTokens is 40`.
- **Traceability check.** `scripts/check-criteria.ts`, run by `check`:
  - reads the IDs in the first column of the `### Criteria` tables of each milestone specification in `plan.md`, from M1 onward (non-functional requirements are excluded), and fails on an ID that appears in two milestones;
  - reads the first string-literal argument of `test`, `it` and `describe` calls in `packages/*/test`, `examples` and `scripts/test`, and matches `<ID>:` exactly, so that `FR-B10:` never covers `FR-B1`;
  - **fails** on a missing ID only for milestones whose specification has a `**Status:**` line reading `in exit` or `done`. For any other status (`proposed`, `in progress`…) it lists missing IDs without failing, so that each task's commit stays green. Setting a milestone `in exit` is the first step of its exit.
- **Unit tests** may target any layer. Most target the pure layers: state-machine transitions, budget arithmetic and wire mapping are tested with tables of examples and with seeded generated cases (a small in-repository pseudo-random generator; see section 6). They need no test doubles. Unit tests of the shell use fakes for ports only.
- **Test doubles only for ports lugos owns.** The rule "do not mock what you do not own" applies: `fetch` is never mocked by hand; provider tests replay recorded cassettes at the HTTP boundary (`recordReplay`).
- **Contract tests for adapters.** `@lugos/testing/contracts` exports runner-agnostic contract suites. `modelPortContract(makePort)` returns a list of `{ name, run }` cases that any test runner can register, and `modelPortScenarios` lists fixed scenarios (a text reply, a reply with one tool call), each with a fixed `ModelRequest`. `makePort(scenario)` returns a port that answers that scenario: a scripted port for `fakeModel`, a port over cassettes recorded for those exact requests for a provider. lugos runs the suite against `fakeModel` and against its provider; third-party adapters can run it too. The M1 cases:
  - when the stream completes, its last part is its only `finish` or `error` part;
  - the tool-call scenario yields a `tool-call` part whose input is a string, passed through unmodified (a port never repairs or drops what the model sent; the loop handles invalid JSON, ADR 0002 section 4);
  - with a signal aborted by `abort()` before the model call, iteration rejects with that signal's reason (an `AbortError`), unwrapped, before any `text-delta` or `tool-call` part (ADR 0002, section 1);
  - `id` is a non-empty `provider:model` string.

  The same pattern will serve `Store`, `VectorPort` and `ApprovalStore` when they arrive.
- **Type-level tests.** Public type inference (for example `result.output` typed from the `output` schema) is asserted in test files that `tsc` type-checks, with `// @ts-expect-error` for misuse.
- **Layout.** Each package has `test/acceptance/` and `test/unit/`. Contract cases live in `@lugos/testing`.

### 6. Rejected or deferred practices

- **Gherkin feature files and a step-definition runner: rejected.** They add a dependency tree and a glue layer between the specification and the code, for readers who all read TypeScript. The Given/When/Then tables in `plan.md`, plus the traceability check, give the same specification-by-example at no cost.
- **Mutation testing: deferred to M4 (Quality).** It needs a licence probe of its dependency tree and an ROI measurement on the core. **Amended 2026-12-09 (`lugos-f32`):** M4 shipped without a mutation harness, and none was adopted since. Faults are planted instead: by hand for each test, which must be seen failing on its assertion before the code is written (AGENTS.md); by each independent judge (M4's planted 88); and in the fault catalogues `scripts/faults/<package>.json` (M10, run by `scripts/ci-local.sh faults`). Adopting a harness would be a new decision, with the licence probe and ROI measurement above.
- **A property-testing library: deferred.** The M1 generators are small enough for an in-repository seeded generator. Revisit in M4 if generators grow.
- **Full tactical DDD and a dependency-injection container: rejected** (sections 1 and 3).

## Consequences

- **Benefits.**
  - The riskiest rules (budgets, decisions, event order, resume) are pure and are tested exhaustively and quickly, on both runners.
  - Interrupt and resume need no separate code path: a run's state is data.
  - Every criterion of the specification is visibly covered by a named test, which shortens the independent judge's work.
  - Third-party adapters get a ready-made way to prove they honour a port.
- **Costs.**
  - The shell-machine split adds indirection: each new behaviour touches the input/command vocabulary.
  - `check-deps.ts` grows layer and purity rules, and a comment- and string-aware scanner.
  - A new script, `check-criteria.ts`, runs in `check`.
- **Changes to the M1 specification:** new criteria FR-A1 to FR-A4 and the task updates in [plan.md](../context/plan.md#m1--specification-proposed-on-2026-11-29).
