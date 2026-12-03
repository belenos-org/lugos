---
"@lugos/otel": minor
---

GenAI metrics (M14, ADR 0017, section 8).

- `TraceOptions` gains `meter?: Meter`, the caller's, from its own provider. With it, `tracedAgent` creates the 14 instruments of semantic-conventions-genai `v0.1.0` once, when it is called, with the conventions' bucket advice, and records them from the same events and clock as the spans: `gen_ai.client.inference.duration`, `time_to_first_chunk` and `time_per_output_chunk`; the per-call token histograms `gen_ai.client.inference.operation.input_tokens` and `output_tokens`; the counters `gen_ai.client.inference.usage.input_tokens`, `output_tokens`, `cache_read.input_tokens`, `cache_write.input_tokens` (with `gen_ai.token.modality: 'unknown'`) and `reasoning.output_tokens`; `gen_ai.invoke_agent.duration`, `inference_calls` and `tool_calls`; and `gen_ai.execute_tool.duration`.
- A deliberate departure from the conventions: token measurements are recorded only for exact usage, whatever follows the model call, none for an estimated one. A model call's duration carries `error.type` only when the model call itself failed, not for a run-level failure after a complete reply. A resumed tool call counts in `tool_calls` and records no duration. No metric attribute holds a run id, a conversation id or a caller attribute.
- Without `meter`, nothing changes: no instrument is created and the spans are the same.
