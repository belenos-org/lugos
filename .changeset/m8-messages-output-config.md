---
'@lugos/provider-http': minor
---

A Messages model's `body` may now set `output_config`, for example `{ output_config: { effort: 'high' } }`; lugos adds its `format` to it for a JSON response format. Only `output_config.format` is reserved.
