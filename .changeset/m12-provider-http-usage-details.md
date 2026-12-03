---
"@lugos/provider-http": minor
---

Usage details on the three wire formats (M12, ADR 0015, section 4). A model call's `finish` usage now carries the detail counts the response reports, each a subset of its total:

- chat completions: `cachedInputTokens` from `usage.prompt_tokens_details.cached_tokens`, `cacheWriteInputTokens` from `prompt_tokens_details.cache_write_tokens`, `reasoningTokens` from `completion_tokens_details.reasoning_tokens`;
- Open Responses: `cachedInputTokens` from `usage.input_tokens_details.cached_tokens`, `reasoningTokens` from `output_tokens_details.reasoning_tokens`;
- Messages API: `cachedInputTokens` from `cache_read_input_tokens`, `cacheWriteInputTokens` from `cache_creation_input_tokens` (both still summed into `inputTokens`), `reasoningTokens` from `output_tokens_details.thinking_tokens` of the last `message_delta`.

A `null` or missing count gives no field. A test that compared a `finish` usage with exactly `{ inputTokens, outputTokens }` sees the new keys when the endpoint reports them.
