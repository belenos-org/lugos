---
'@lugos/core': minor
'@lugos/testing': minor
'@lugos/provider-http': minor
---

`@lugos/core` runs tools: `AgentConfig` takes `tools` and `maxParallelTools`, results follow call order, and tool failures go back to the model as error results. `@lugos/testing` adds `fakeModel`, `fixedClock`, `sequentialIds` and the `@lugos/testing/contracts` entry (`modelPortContract`, `modelPortScenarios`). `@lugos/provider-http` adds `httpProvider({ baseURL, apiKey })` with streaming chat, tool calls, JSON output, retries and `ProviderError`.
