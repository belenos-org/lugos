---
"@lugos/otel": minor
---

Prompt and usage-detail attributes (M12, ADR 0015).

- `TraceOptions` gains `prompt?: { name, version }`. With it, each `chat` span carries `gen_ai.prompt.name` and `gen_ai.prompt.version`; the agent and tool spans carry neither. A resolved prompt of `@lugos/models` has this shape, and its label is not recorded.
- A `chat` span carries `gen_ai.usage.cache_read.input_tokens`, `gen_ai.usage.cache_write.input_tokens` and `gen_ai.usage.reasoning.output_tokens` from the model call's `cachedInputTokens`, `cacheWriteInputTokens` and `reasoningTokens`, each only when present and non-zero, as the conventions `v0.1.0` recommend. The agent span keeps only the run's input and output totals.

Without the option and with a model that reports no detail, the spans are unchanged.
