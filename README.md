# lugos

**Build AI agents you can test offline, keep within budget and run in production, with no lock-in and no toll.**

[![CI](https://github.com/belenos-org/lugos/actions/workflows/ci.yml/badge.svg)](https://github.com/belenos-org/lugos/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/@lugos/core?label=%40lugos%2Fcore)](https://www.npmjs.com/package/@lugos/core)
[![Licence: CeCILL-C](https://img.shields.io/badge/licence-CeCILL--C-blue)](#licence)

lugos is a small TypeScript library for building AI agents: a model that calls your tools, step by step, until it can answer. It runs on Bun and Node, talks to any inference endpoint, and keeps every outside service (models, stores, queues) behind an adapter that your application chooses.

> **Status.** Version 0.9.0 is [on npm](https://www.npmjs.com/package/@lugos/core) for 13 of the 16 packages listed below. `@lugos/models`, `@lugos/context` and `@lugos/governance` are on `main`, for the next release. Until 1.0.0, a minor release may break the API ([versioning](docs/versioning.md)).

<br>

## Why lugos

An agent that works in a demo takes an afternoon. Running one in production raises other questions, and lugos answers each one in the library itself, with no service to subscribe to:

| In production… | lugos gives you | Read |
|---|---|---|
| every test calls a paid model and gives a different answer | a scripted fake model, record and replay of HTTP exchanges, a fixed clock and ids: tests run in milliseconds with the network denied | [testing](docs/guides/testing.md) |
| one run loops and nobody notices until the invoice | step and token budgets on every run, an explicit stop reason, and a hook of yours to cap spending | [core](docs/guides/core.md) |
| a tool writes before anyone approved it | tools that declare their effect (`read`, `write`, `external`) and approvals stored and resumed exactly once | [hitl](docs/guides/hitl.md) |
| a deploy kills a run, or runs a payment twice | durable runs: the run is saved at each step and resumes after a restart, and a write tool gets an idempotency key so it never runs twice | [ADR 0008](docs/decisions/0008-durable-runs.md) |
| the framework picks a vendor for you | no default model, endpoint or vendor SDK: any endpoint that speaks chat completions (the format most hosted and local servers accept), Open Responses or the Messages API | [provider-http](docs/guides/provider-http.md) |
| it sends telemetry home, or sells the feature you need | one edition, all free software, no telemetry, no implicit network call, checked by CI on every commit | [ADR 0001](docs/decisions/0001-foundations.md) |
| it pulls half of npm | `@lugos/core` has one runtime dependency (`@standard-schema/spec`, types only) and unpacks to 0.2 MB; you add only the packages you use | [ADR 0009](docs/decisions/0009-core-size-target.md) |

<br>

## Quickstart

```sh
bun add @lugos/core @lugos/tools @lugos/testing zod   # or: npm install …
```

This agent runs as is, with no API key and no network: the model is scripted.

```ts runnable
import { defineAgent } from '@lugos/core'
import { fakeModel } from '@lugos/testing'
import { defineTool } from '@lugos/tools'
import { z } from 'zod'

// 1. A tool: a typed input, a declared effect, and your code.
const weather = defineTool({
  name: 'weather',
  description: 'Give the weather forecast for a city.',
  input: z.object({ city: z.string() }),
  effect: 'read',
  execute: ({ city }) => (city === 'Lyon' ? 'sunny, 21 °C' : 'unknown'),
})

// 2. A model. Here a script: first a tool call, then an answer. In production, an HTTP model.
const model = fakeModel([
  [
    { type: 'tool-call', callId: 'c1', name: 'weather', input: '{"city":"Lyon"}' },
    { type: 'finish', finishReason: { unified: 'tool-calls' }, usage: { inputTokens: 50, outputTokens: 9 } },
  ],
  [
    { type: 'text-delta', delta: 'It will be sunny in Lyon, 21 °C.' },
    { type: 'finish', finishReason: { unified: 'stop' }, usage: { inputTokens: 70, outputTokens: 11 } },
  ],
])

// 3. An agent with a budget, then a run.
const agent = defineAgent({
  name: 'forecaster',
  instructions: 'Answer weather questions with the weather tool only.',
  model,
  tools: [weather],
  budget: { maxSteps: 4, maxOutputTokens: 500 },
})

const run = agent.run('What is the weather in Lyon?')
for await (const event of run) {
  if (event.type === 'tool.call') console.log('tool call:', event.call.name)
}
const { output, stopReason, usage } = await run.result
console.log(stopReason, output, usage.inputTokens) // end, "It will be sunny in Lyon, 21 °C.", 120
if (stopReason !== 'end') throw new Error(`the run stopped with ${stopReason}`)
```

**To use a real model**, replace the script with an adapter for your endpoint. The key is read at each request and never stored:

```ts
import { httpProvider } from '@lugos/provider-http'

declare function readSecret(name: string): string // your secret store or environment

const provider = httpProvider({
  name: 'my-provider',
  baseURL: 'https://inference.example.com/v1', // any chat-completions endpoint
  apiKey: () => readSecret('INFERENCE_API_KEY'),
})

// Then, in defineAgent: model: provider.chat('my-model')
// provider.responses(…) and provider.messages(…) speak the two other formats.
export const model = provider.chat('my-model')
```

Next step: the [core guide](docs/guides/core.md), a complete program explained line by line.

<br>

## How it works

```mermaid
flowchart LR
  app["Your application<br/>services, policies, keys"]
  subgraph lugos["lugos"]
    agent["Agent<br/>tool loop, budgets"]
    events["Typed events"]
  end
  subgraph adapters["Adapters you pass in"]
    model["Model<br/>any HTTP endpoint"]
    stores["Stores<br/>runs, approvals, vectors"]
    remote["Tools<br/>yours, MCP, A2A"]
  end
  app -->|"run(input, context)"| agent
  agent --> model
  agent --> stores
  agent --> remote
  agent --> events
  events --> ui["UI (AG-UI)"]
  events --> traces["Traces (OpenTelemetry)"]
  events --> tests["Tests"]
```

What you just ran, in a picture. The core knows only interfaces, called *ports*; you give it *adapters* that implement them: an HTTP model, your database, your tools. MCP and A2A are open protocols for remote tools and remote agents; AG-UI is an open protocol for streaming a run to a web page. Every run is a stream of typed events, and the final result is computed from that stream, so your UI, your logs and your tests all see the same thing.

<br>

## How lugos compares

Checked on 7 December 2026 in each project's own code, package manifest and pricing page. The full table, with every source and three more criteria, is in **[docs/comparison.md](docs/comparison.md)**.

| | Telemetry by default | A model given as a string, or none | Paid layer around the library | Core npm package |
|---|---|---|---|---|
| **lugos** | none | no default: you pass an adapter | none | 1 dependency, 0.2 MB |
| LangChain.js / LangGraph.js | none (opt-in) | vendor guessed from the name | platform, paid agent server | 7 deps, 8.0 MB |
| Mastra | **on** | resolved through a model catalogue | platform, licence-key code in `ee/` | 30 deps, 44.2 MB |
| Strands Agents | none | a cloud vendor's model | none | 9 deps, 5.7 MB |
| CrewAI | **on** | a vendor's model | platform | Python only |
| AI SDK | opt-in | sent to a hosted gateway | hosted gateway | 3 deps, 8.6 MB |
| OpenAI Agents JS | **on** (Node) | the vendor's model | none in the library | 4 deps, 11.1 MB |

Budgets, human approval and resumable state now exist almost everywhere: lugos does not claim them alone. These frameworks have strengths lugos does not try to match: many more integrations, hosted studios, Python-first APIs and large communities. **Pick lugos** when you want a small library you fully own, tests that never touch the network, and no vendor in the dependency tree. **Pick another** when you want a platform. Harness², often cited next to them, is a research method from Google for improving an agent's harness, not an SDK: see [the comparison page](docs/comparison.md#harness).

<br>

## Find your way

| I want to… | Go to |
|---|---|
| Build my first agent | [core guide](docs/guides/core.md), then [tools](docs/guides/tools.md) |
| Test an agent without a network | [testing guide](docs/guides/testing.md) |
| Connect a model endpoint | [provider-http guide](docs/guides/provider-http.md) |
| Ask a human before a tool writes | [hitl guide](docs/guides/hitl.md) |
| Answer from my own documents | [rag guide](docs/guides/rag.md) |
| Stream to a web UI | [ag-ui guide](docs/guides/ag-ui.md), [elysia guide](docs/guides/elysia.md) |
| Use MCP servers or remote agents | [mcp guide](docs/guides/mcp.md), [a2a guide](docs/guides/a2a.md) |
| Measure quality | [evals guide](docs/guides/evals.md) |
| Trace runs | [otel guide](docs/guides/otel.md) |
| See complete applications | [examples](#examples) |
| Read every feature in detail | [docs/features.md](docs/features.md) |

<br>

## Packages

Install only what you need: every package builds on `@lugos/core`, and none pulls a vendor SDK.

```mermaid
flowchart LR
  core["@lugos/core<br/>agents, tool loop, budgets,<br/>events, durable runs"]
  core --> build["Build<br/>tools · models · context · provider-http"]
  core --> trust["Trust<br/>hitl · governance · rag"]
  core --> connect["Connect<br/>ag-ui · a2ui · elysia · mcp · a2a"]
  core --> check["Check<br/>testing · evals · otel"]
```

| Package | What it is for |
|---|---|
| [`@lugos/core`](typescript/packages/core/README.md) | Agents, the tool loop, budgets, cancellation, middleware, events, conversations, durable runs |
| [`@lugos/provider-http`](typescript/packages/provider-http/README.md) | Models, embeddings and transcription over any HTTP endpoint: chat completions, Open Responses, Messages API |
| [`@lugos/tools`](typescript/packages/tools/README.md) | Typed tools with validation, timeouts, size caps, retries; a subagent as a tool |
| [`@lugos/models`](typescript/packages/models/README.md) | Fallback, routing, response caching and rate limiting of model calls; prompt sources |
| [`@lugos/context`](typescript/packages/context/README.md) | Compaction, per-step tool selection and redaction of model requests |
| [`@lugos/hitl`](typescript/packages/hitl/README.md) | Approvals, questions to the user, review queues, durable runs over a store |
| [`@lugos/governance`](typescript/packages/governance/README.md) | Tenant-scoped stores, erasure by subject, audit trail, stores sealed with your keys |
| [`@lugos/rag`](typescript/packages/rag/README.md) | Chunking, indexing, retrieval with mandatory filters, citations, a grounding guard |
| [`@lugos/ag-ui`](typescript/packages/ag-ui/README.md) | A run as AG-UI events over Server-Sent Events |
| [`@lugos/a2ui`](typescript/packages/a2ui/README.md) | A2UI surfaces from tool results, checked against your catalogue |
| [`@lugos/elysia`](typescript/packages/elysia/README.md) | An Elysia plugin that serves agents over AG-UI |
| [`@lugos/mcp`](typescript/packages/mcp/README.md) | MCP servers' tools as lugos tools |
| [`@lugos/a2a`](typescript/packages/a2a/README.md) | A remote A2A agent as a tool |
| [`@lugos/testing`](typescript/packages/testing/README.md) | Fake models, record and replay, network denial, fixed clock and ids, contract suites |
| [`@lugos/evals`](typescript/packages/evals/README.md) | Scorers, golden sets, judges, reports and CI thresholds |
| [`@lugos/otel`](typescript/packages/otel/README.md) | Opt-in OpenTelemetry spans and metrics, in your tracer |

All packages share one version. [docs/versioning.md](docs/versioning.md) says what the public API is, and [docs/standards.md](docs/standards.md) lists each standard lugos follows with the tests that prove it.

<br>

## Examples

Each example runs offline in CI, with scripted models.

| Example | What it shows |
|---|---|
| [agent-with-tool](typescript/examples/agent-with-tool) | The smallest agent, on Bun and Node |
| [reader-conversation](typescript/examples/reader-conversation/README.md) | A grounded chat with citations, follow-up questions and answer cards in the browser |
| [summary-to-validate](typescript/examples/summary-to-validate/README.md) | An editor approves, edits or refuses a write, even after a restart |
| [governed-run](typescript/examples/governed-run) | A durable, audited, encrypted run, killed, recovered and resumed |
| [golden-set](typescript/examples/golden-set/README.md) | A 30-question golden set scored in CI |

More in [`typescript/examples/`](typescript/examples): subagent approvals, trace propagation, shared redaction, compaction.

<br>

## What lugos is not

**Not a platform:** no hosted service, dashboard or console. **Not your policy:** what is published, who may approve and how much a user may spend are your rules, applied in hooks. **Not your storage:** runs, vectors and conversations live in your stores, behind ports. **Not a compliance claim:** `@lugos/governance` gives mechanisms; certification is your process.

<br>

## Requirements

Bun 1.4 or later, or Node 22 or later (tested on 22, 24 and 26); TypeScript 5, ESM only; any inference endpoint that speaks chat completions, Open Responses or the Messages API.

**Python and Rust.** [`python/`](python/README.md) and [`rust/`](rust/README.md) hold hand-written implementations of eight packages (pre-alpha, not published). The TypeScript tests are their specification, checked by [parity maps](conformance/parity/python.md), and a durable run started in one language resumes in another ([ADR 0018](docs/decisions/0018-multi-language-ports.md)).

**Repository layout.** One folder per language ([ADR 0019](docs/decisions/0019-symmetric-language-layout.md)): [`typescript/`](typescript/AGENTS.md) holds the reference, its packages under `typescript/packages/`, their API snapshots under `typescript/api/` and the runnable examples under `typescript/examples/`; [`python/`](python/README.md) and [`rust/`](rust/README.md) each hold an implementation and its API snapshots under `api/`. What the languages share stays at the root: the cross-language suite in [`conformance/`](conformance/divergences.md), the documents in [`docs/`](docs/), the gates in [`scripts/`](scripts/AGENTS.md), and the Bun workspace that runs them.

<br>

## Contributing

Read [AGENTS.md](AGENTS.md), then the `AGENTS.md` of the folder you change: the rules apply to every contributor, human or AI. Each commit carries a `Signed-off-by` line (DCO). Past and planned milestones are in the [roadmap](docs/roadmap.md). Report vulnerabilities privately, as [SECURITY.md](SECURITY.md) says. lugos has a sibling, [belisama](https://github.com/belenos-org/belisama), a free editing library for structured articles, with the same promises. Neither depends on the other, except belisama's optional `@belisama/ai`.

<br>

## Licence

lugos is free software under the **CeCILL-C** licence (SPDX: `CECILL-C`), a weak copyleft licence under French law, made for libraries:

- **You may use lugos in any software, proprietary included.** Keep its notices, and say in an "About" or "Third-party licences" page that your software uses lugos under CeCILL-C.
- **If you distribute a modified lugos**, your changes to lugos stay under CeCILL-C, and you give access to their source.
- CeCILL-C is free software according to the FSF. It is not OSI-approved, and a GPL program cannot include lugos.

The texts are in [LICENSE](LICENSE) (English) and [LICENSE.fr](LICENSE.fr) (French), equally authoritative. This summary is not legal advice: the licence text prevails.

*lugos is named after Lugus, the Gaulish god of all crafts; the name also echoes the Greek* logos.
