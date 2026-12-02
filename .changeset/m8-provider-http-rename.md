---
'@lugos/provider-http': minor
---

The provider package is renamed `@lugos/provider-http` (ADR 0012, P2): it serves several wire formats, not one vendor's. `openAICompatible(config)` becomes `httpProvider(config)`, and the types `OpenAICompatibleConfig` and `OpenAICompatibleProvider` become `HttpProviderConfig` and `HttpProvider`. Behaviour is unchanged, the default `name` (`openai-compatible`) included. Nothing was published under the old name.
