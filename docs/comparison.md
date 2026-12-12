# How lugos compares

Other agent frameworks are good at many things lugos does not try to do. This page sets them side by side on the points where lugos makes a promise, so that you can choose with facts. Every cell below was read on **7 December 2026** from the project's own repository, package manifest, documentation or pricing page, listed under [Sources](#sources). Projects change: if a cell is out of date, please [open an issue](https://github.com/belenos-org/lugos/issues) and it will be corrected or removed.

## At a glance

| | **lugos** | **LangChain.js / LangGraph.js** | **Mastra** | **Strands Agents** | **CrewAI** | **AI SDK** (`ai`) | **OpenAI Agents JS** |
|---|---|---|---|---|---|---|---|
| Languages | TypeScript; Python and Rust ports (pre-alpha) | TypeScript (Python is separate) | TypeScript | Python, TypeScript; Rust preview | Python only | TypeScript | TypeScript |
| Licence | CeCILL-C | MIT | Apache-2.0, except `ee/` folders (proprietary, licence key for production) | Apache-2.0 | MIT | Apache-2.0 | MIT |
| Paid tier around the library | None | LangSmith platform; paid agent server, self-hosting on the enterprise plan | Hosted platform; enterprise features in `ee/` | None in the repository | Hosted platform with enterprise plan | Hosted gateway | None in the library |
| Telemetry by default | None | None (tracing is opt-in) | **On**: PostHog, opt-out by variable | None | **On**: OpenTelemetry to the vendor, opt-out by variable | Opt-in (`experimental_telemetry`) | **On** in Node: traces to the vendor, opt-out by variable |
| Model when none is given, or given as a string | None: you pass an adapter | Vendor guessed from the model name; optional hosted gateway | `"provider/model"` resolved through a downloaded model catalogue | A cloud vendor's model | A cloud vendor's model | A string goes to the hosted gateway | The vendor's model |
| Vendor SDK in the core package's dependencies | None | The vendor's platform client (`langsmith`) | Telemetry client | A cloud vendor's SDK | A vendor's SDK | Hosted gateway client | The vendor's SDK |
| Direct dependencies of the core npm package | 1 | 7 (`@langchain/core`) | 30 (`@mastra/core`) | 9 | — (PyPI: 32) | 3 | 4 |
| Unpacked size of the core npm package | 0.2 MB | 8.0 MB | 44.2 MB | 5.7 MB | — | 8.6 MB | 11.1 MB (`agents-core`) |
| Scripted fake model shipped | Yes, with record and replay of HTTP exchanges | Yes (fake chat models) | Undocumented test export | Not found | No: `crewai test` needs a live model | Yes (mock models) | Not checked |
| Step and token budgets | Yes, with an explicit stop reason | Yes (limits, middleware) | Yes (`maxSteps`) | Yes (turns, tokens) | Yes (iterations, rate, time) | Yes (`stopWhen`) | Yes (`maxTurns`) |
| Durable runs that survive a restart | Yes: save points, leases, recovery | Checkpointers; the multi-worker runtime is paid | Workflow snapshots | Session stores | Flow persistence | Not checked | Serialisable run state |
| Human approval of tool calls | Yes, stored and resumed once | Yes (middleware, interrupts) | Yes | Yes (interrupts) | Yes (human input) | Yes | Yes |

## What this means

- **Most frameworks now cover the basics.** Budgets, human approval and resumable state exist almost everywhere. lugos does not claim to be the only one with them.
- **The differences are in what comes with the library.** Several frameworks send telemetry by default, pick a vendor's model when you give none, or keep features behind a licence key or a hosted service. lugos does none of these, and its CI proves it on every commit: the dependency tree may not contain a hosted gateway client, tests run with the network denied, and no package has a default endpoint.
- **You install only what you use.** The core has one runtime dependency. You add packages one by one, and every outside service is an adapter you write or pick.
- **Choose something else when** you want hundreds of ready-made integrations, a hosted studio or console, a Python-first framework today, or a large community. Those are real strengths of the projects above.

## Harness²

Harness² (Google Research, Apache-2.0) is not an agent SDK: it is a research method, with reference code in Python, that improves an agent's *harness* (its prompt, tools, memory, subagents) around a fixed model. It answers a different question from lugos, which is the library the harness is built with. lugos keeps those parts as explicit values: instructions, tools, middleware and budgets are plain data passed to `defineAgent`. No integration between the two is claimed.

## Sources

Read on 7 December 2026.

- **LangChain.js / LangGraph.js**: [langchainjs](https://github.com/langchain-ai/langchainjs) (licence; `@langchain/core` testing fakes; `LANGSMITH_TRACING`; optional gateway in `libs/langchain-core/src/utils/gateway.ts`), [langgraphjs](https://github.com/langchain-ai/langgraphjs), [npm `@langchain/core`](https://registry.npmjs.org/@langchain/core/latest), [pricing](https://www.langchain.com/pricing).
- **Mastra**: [repository](https://github.com/mastra-ai/mastra) (`LICENSE.md`, `ee/LICENSE`, `packages/core/src/telemetry/posthog.ts`, `packages/core/src/llm/model/gateways/`), [npm `@mastra/core`](https://registry.npmjs.org/@mastra/core/latest), [pricing](https://mastra.ai/pricing), [issue 22113](https://github.com/mastra-ai/mastra/issues/22113).
- **Strands Agents**: [harness-sdk](https://github.com/strands-agents/harness-sdk) (`strands-ts/src/agent/agent.ts`, `models/defaults.ts`, `types/agent.ts`), [npm `@strands-agents/sdk`](https://registry.npmjs.org/@strands-agents/sdk/latest), [PyPI `strands-agents`](https://pypi.org/pypi/strands-agents/json).
- **CrewAI**: [repository](https://github.com/crewAIInc/crewAI) (`telemetry.py`, `constants.py`), [telemetry documentation](https://docs.crewai.com/en/telemetry), [PyPI `crewai`](https://pypi.org/pypi/crewai/json), [pricing](https://www.crewai.com/pricing).
- **AI SDK**: [repository](https://github.com/vercel/ai) (`packages/ai/src/model/resolve-model.ts`, `ai/test`), [npm `ai`](https://registry.npmjs.org/ai/latest).
- **OpenAI Agents JS**: [repository](https://github.com/openai/openai-agents-js) (`agents-core/src/config.ts`, `defaultModel.ts`), [npm `@openai/agents`](https://registry.npmjs.org/@openai/agents/latest).
- **Harness²**: [repository](https://github.com/google-research/harness2), [paper](https://arxiv.org/abs/2610.14224).
- **lugos**: [npm `@lugos/core`](https://registry.npmjs.org/@lugos/core/latest) 0.9.0 (one dependency, `@standard-schema/spec`); the licence and network gates in [scripts/AGENTS.md](../scripts/AGENTS.md).
