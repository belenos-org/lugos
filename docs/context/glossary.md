# Glossary

Each term has one meaning. Code, tests, events and documentation use these words and no synonyms ([ADR 0003](../decisions/0003-code-and-test-architecture.md), section 3).

| Term | Meaning | Not to be confused with |
|---|---|---|
| **Agent** | An immutable definition returned by `defineAgent`: a model, tools, middleware, a budget and an optional output schema. It holds no run state. | A run |
| **Run** | One execution of an agent, identified by its `runId`. An interrupted run that is resumed is the **same run**: it keeps its `runId`, and each execution emits its own `run.started` and terminal event. | A step |
| **Step** | One model call within a run, with the tool calls its reply triggers. `maxSteps` counts steps, including a step whose reply a `guide` decision discarded. Hook contexts are `StepContext`. | A tool call |
| **Model call** | One `ModelPort.stream` invocation. A step has exactly one. Always written in full, never shortened to *call*. | A tool call |
| **Turn** | One scripted reply in a `fakeModel` script or a test model. Each step consumes one turn. The word is used only for scripts. | A step |
| **Tool call** | One request by the model to run a tool, identified by its `callId`. Several tool calls returned in one reply form a **batch**. Always written in full. | A model call |
| **Tool result** | The answer to one tool call, sent back to the model: a value, an error or a denial. Always untrusted content. | — |
| **Effect** | What a tool does to the world: `read`, `write` or `external`. | A command |
| **Hook** | A point where middleware is consulted: `beforeModel`, `afterModel`, `beforeTool`, `afterTool`. | — |
| **Decision** | What a hook returns: `proceed`, `deny`, `guide` or `interrupt`. | — |
| **Interrupt** | A pause of a run that waits for an outside answer, usually an approval. The run ends with `interrupted` and carries its serialized state. | An abort |
| **Abort** | A cancellation by the caller through an `AbortSignal`. The run ends with `aborted`. | An interrupt |
| **Resume** | Starting a run again from a serialized state, with answers to its pending approvals. | A retry |
| **Approvals** | The answers supplied on resume, by interrupt request id: `approved` or `denied`. | — |
| **Retry** | Repeating a failed HTTP request inside a provider. The agent loop never retries. | A resume |
| **Budget** | The limits of one run: `maxSteps`, and optionally input tokens, output tokens and cost. | — |
| **Usage** | Tokens consumed (`inputTokens`, `outputTokens`), either by one model call (the `usage` event) or summed over a run (`RunResult.usage`). It is marked `estimated` when any count was not reported and its worst case was charged instead; a sum is estimated when any of its terms is. | Cost |
| **Cost** | Money computed from usage and the caller's price table. Providers never compute cost. | Usage |
| **Price table** | The caller's prices per million input and output tokens, keyed by `ModelPort.id`. | — |
| **Stop reason** | Why a run finished: `end`, `max_steps`, `budget`, `aborted`, `interrupted` or `denied`. A failure ends with `run.error` instead. | — |
| **Port** | An interface owned by the core, which adapters implement. | An adapter |
| **Adapter** | A caller-constructed implementation of a port, for example the OpenAI-compatible provider. | A port |
| **Input** (of the state machine) | A fact fed to `transition`: something that happened. | User input |
| **Command** | A request from `transition` to the shell: emit an event, call the model, run tools, consult a hook, finish. | The effect of a tool |
| **Shell** | The imperative code that executes state-machine commands and feeds their outcomes back as inputs. | — |
| **Cassette** | A recorded HTTP exchange replayed in tests, with secrets redacted. | — |
| **Contract suite** | A runner-agnostic list of test cases that any implementation of a port must pass. | — |
