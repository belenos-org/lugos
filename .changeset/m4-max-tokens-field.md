---
'@lugos/provider-openai-compatible': minor
---
Add the `maxTokensField` option (`'max_tokens'`, the default, or `'max_completion_tokens'`): the chat request field that carries `maxOutputTokens`. Any other value throws `LugosConfigError`.
