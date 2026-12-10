---
"@lugos/provider-http": minor
---

Image and file parts in the three wire formats (M20, ADR 0025).

- Chat Completions: `image_url` (a URL or a data URL) and `file` (`file_data` as a data URL, `filename`); a user message of one text part stays a string. Open Responses: `input_image`, `input_file` (`file_data` as a data URL, or `file_url`), and tool content as a `function_call_output.output` list. Messages API: `image` and `document` blocks with a `base64` or `url` source, and tool content in `tool_result.content`.
- `ProviderErrorCode` gains `mapping_unsupported`: Chat Completions refuses a request holding tool content or a PDF by URL before anything is sent, with status 0, not retryable and `requestSent: false`, so the model call is not charged. The tool has already run; the remedy is a `prepareModel` middleware that sends each tool content result as its JSON output alone (see the README).
