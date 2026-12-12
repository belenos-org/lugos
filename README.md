# Lugos

**Build AI agents you can test offline, run within a budget, and connect to the models and services you choose.**

[![CI](https://github.com/belenos-org/lugos/actions/workflows/ci.yml/badge.svg)](https://github.com/belenos-org/lugos/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/%40lugos%2Fcore?label=npm)](https://www.npmjs.com/package/@lugos/core)
[![PyPI](https://img.shields.io/pypi/v/lugos-core?label=PyPI)](https://pypi.org/project/lugos-core/)
[![Licence: CeCILL-C](https://img.shields.io/badge/licence-CeCILL--C-blue)](#licence)

Lugos is a free-software SDK for building agents that call your tools and stream typed events as they run. Your application supplies the model, tools and storage. Lugos runs the agent loop, applies step and token limits, and can pause for human approval or resume from a checkpoint.

## Choose your SDK

| Language | Availability | Start here |
|---|---|---|
| TypeScript | Reference SDK. Version 0.9.0 is on npm for 13 packages. Runs on Bun 1.4+ or Node.js 22+. | [Quickstart](#typescript) · [Core guide](docs/guides/core.md) |
| Python | Pre-alpha SDK for Python 3.11+. Version 0.1.0 is on PyPI for 11 packages. | [Quickstart](#python) · [Python SDK](python/README.md) |
| Rust | Pre-alpha SDK for Rust 1.85+ (edition 2024). Version 0.1.1 is on crates.io for 11 crates. | [Quickstart](#rust) · [Rust SDK](rust/README.md) |

All three SDKs cover the agent loop, test helpers, HTTP inference, tools, approvals, retrieval, evaluations and OpenTelemetry. Python and Rust are independent implementations tested against shared fixtures from the TypeScript reference. See the [Python parity map](conformance/parity/python.md), [Rust parity map](conformance/parity/rust.md) and [known differences](conformance/divergences.md).

Use TypeScript for the AG-UI, A2UI, Elysia, MCP and A2A packages. Their Python ports (`lugos-a2ui`, `lugos-ag-ui` with the router and an ASGI application, `lugos-mcp`, `lugos-a2a`), and `lugos-fastapi`, the FastAPI counterpart of the Elysia plugin, are in the repository, not published. The Rust ports of MCP, A2A and AG-UI, `lugos-mcp`, `lugos-a2a` and `lugos-ag-ui` (with the router and its approvals), are in the repository too, not published, and install from git (`cargo add --git https://github.com/belenos-org/lugos lugos-mcp lugos-core`), as does `lugos-axum`, the axum counterpart of the Elysia plugin; Rust has no A2UI port. The TypeScript `models`, `context` and `governance` packages are available from the repository for the next release; their Python ports are on PyPI and their Rust ports on crates.io. See the [versioning policy](docs/versioning.md) for API stability before 1.0, and the [compatibility matrix](docs/compatibility.md) for the reference each Python and Rust release follows.

## Quickstart

Each example runs the same one-step agent with a scripted model. After setup, it needs no API key or network connection and prints:

```text
Hello from Lugos!
```

<a name="typescript"></a>
<details>
<summary>TypeScript</summary>


Create a project and install the released packages:

```sh
mkdir lugos-hello-ts
cd lugos-hello-ts
npm init -y
npm pkg set type=module
npm install @lugos/core@0.9.0 @lugos/testing@0.9.0
```

Save as `hello.ts`:

```ts runnable
import { defineAgent } from '@lugos/core'
import { fakeModel } from '@lugos/testing'

const agent = defineAgent({
  name: 'greeter',
  model: fakeModel([
    [
      { type: 'text-delta', delta: 'Hello from Lugos!' },
      { type: 'finish', finishReason: { unified: 'stop' } },
    ],
  ]),
  budget: { maxSteps: 1 },
})

const { output, stopReason } = await agent.run('Say hello').result
if (stopReason !== 'end' || output !== 'Hello from Lugos!') {
  throw new Error('The greeter did not finish as expected')
}
console.log(output)
```

```sh
bun run hello.ts
# Or with Node.js 22+
node --experimental-strip-types hello.ts
```

[Add a tool to your agent](typescript/examples/agent-with-tool) or [connect an HTTP model](docs/guides/provider-http.md).

</details>

<a name="python"></a>
<details>
<summary>Python</summary>


Create a project and install the released packages:

```sh
mkdir lugos-hello-py
cd lugos-hello-py
python3 -m venv .venv
. .venv/bin/activate
pip install lugos-core==0.1.0 lugos-testing==0.1.0
```

Save as `hello.py`:

```python
import asyncio

from lugos.core import Budget, FinishPart, FinishReason, TextDeltaPart, define_agent
from lugos.testing import fake_model

agent = define_agent(
    name="greeter",
    model=fake_model([
        [
            TextDeltaPart(delta="Hello from Lugos!"),
            FinishPart(finish_reason=FinishReason(unified="stop")),
        ],
    ]),
    budget=Budget(max_steps=1),
)


async def main():
    result = await agent.run("Say hello").result
    assert result.stop_reason == "end" and result.output == "Hello from Lugos!"
    print(result.output)


asyncio.run(main())
```

```sh
python hello.py
```

[Explore the Python packages and workspace](python/README.md).

</details>

<a name="rust"></a>
<details>
<summary>Rust</summary>


Create a project and add the released crates:

```sh
cargo new --bin lugos-hello-rust
cd lugos-hello-rust
cargo add lugos-core@0.1.1 lugos-testing@0.1.1
cargo add futures@0.3.34 --no-default-features --features executor
```

Replace `src/main.rs` with:

```rust
use futures::executor::block_on;
use lugos_core::{
    AgentOptions, Budget, FinishReason, LugosError, ModelStreamPart, RunOptions, StopReason,
    UnifiedFinishReason, define_agent,
};
use lugos_testing::fake_model;
use std::sync::Arc;

fn main() -> Result<(), LugosError> {
    let model = fake_model(vec![vec![
        ModelStreamPart::TextDelta { delta: "Hello from Lugos!".into() },
        ModelStreamPart::Finish {
            finish_reason: FinishReason { unified: UnifiedFinishReason::Stop, raw: None },
            usage: None,
        },
    ]]);
    let mut options = AgentOptions::<()>::default();
    options.name = "greeter".into();
    let agent = define_agent(Arc::new(model), Budget::new(1), options)?;
    let result = block_on(agent.run("Say hello", RunOptions::default())?.result());
    let output = result.output.as_ref().and_then(|value| value.as_str());
    assert_eq!(result.stop_reason, Some(StopReason::End));
    assert_eq!(output, Some("Hello from Lugos!"));
    println!("{}", output.expect("the greeter returned text"));
    Ok(())
}
```

```sh
cargo run --quiet
```

[Explore the Rust crates and bring your own model or executor](rust/README.md).

</details>

## Why Lugos

- **Test the whole agent offline.** Script model replies, replay recorded HTTP exchanges, and supply fixed clocks and IDs. [Testing guide](docs/guides/testing.md)
- **Control each run.** Set step and token budgets, inspect the stop reason, and use hooks for application policies such as spending limits. [Core guide](docs/guides/core.md)
- **Pause before a sensitive action.** Gate tool calls on approval and use your own run store to recover from a restart. Durable runs give write and external tools idempotency keys that your adapters can honour. [Human approval guide](docs/guides/hitl.md) · [Durable runs design](docs/decisions/0008-durable-runs.md)
- **Keep control of network access.** You provide the model endpoint and service adapters. The HTTP adapter supports Chat Completions, Open Responses and the Messages API. OpenTelemetry reporting is opt-in through your tracer. [HTTP provider guide](docs/guides/provider-http.md) · [Telemetry guide](docs/guides/otel.md)

The SDK is free software under CeCILL-C. It has no hosted-service requirement, paid SDK tier or built-in telemetry reporting. See the [project foundations](docs/decisions/0001-foundations.md) and the [sourced framework comparison](docs/comparison.md).

## What are you building?

| If you want to… | Try this next |
|---|---|
| Call a typed tool from a model | [Agent with a tool](typescript/examples/agent-with-tool) |
| Answer questions from your own documents with citations | [Reader conversation](typescript/examples/reader-conversation/README.md) · [Retrieval guide](docs/guides/rag.md) |
| Let an editor review a draft before publishing | [Summary to validate](typescript/examples/summary-to-validate/README.md) |
| Recover a durable run with an audit trail | [Governed run](typescript/examples/governed-run) |
| Catch quality regressions in CI | [Golden-set example](typescript/examples/golden-set/README.md) · [Evaluation guide](docs/guides/evals.md) |
| Stream to a web UI or connect remote tools and agents | [AG-UI](docs/guides/ag-ui.md) · [MCP](docs/guides/mcp.md) · [A2A](docs/guides/a2a.md) |

See the [TypeScript package reference](docs/features.md), [all TypeScript examples](typescript/examples), [standards and conformance](docs/standards.md), and the [roadmap](docs/roadmap.md).

## Get involved

- **Ask a usage question or share what you are building.** Open a [GitHub issue](https://github.com/belenos-org/lugos/issues/new) with your SDK language, what you are trying to do and where you got stuck.
- **Report a bug.** Include the SDK version or commit, your runtime, a small example and the expected and actual output. Search [existing issues](https://github.com/belenos-org/lugos/issues) first.
- **Contribute a fix, example or guide.** Read [CONTRIBUTING.md](CONTRIBUTING.md) and [AGENTS.md](AGENTS.md). Sign off commits with `git commit -s` (DCO).
- **Report a vulnerability privately.** Follow the [security policy](SECURITY.md).

**Repository layout.** One folder per language ([ADR 0019](docs/decisions/0019-symmetric-language-layout.md)): [`typescript/`](typescript/AGENTS.md) holds the reference, its packages under `typescript/packages/`, their API snapshots under `typescript/api/` and the runnable examples under `typescript/examples/`; [`python/`](python/README.md) and [`rust/`](rust/README.md) each hold an implementation and its API snapshots under `api/`. What the languages share stays at the root: the cross-language suite in [`conformance/`](conformance/divergences.md), the documents in [`docs/`](docs/), the gates in [`scripts/`](scripts/AGENTS.md), and the Bun workspace that runs them.

## Licence

Lugos is free software under **CeCILL-C v1.0**, a weak-copyleft licence for libraries. See [LICENSE](LICENSE) (English) and [LICENSE.fr](LICENSE.fr) (French).
