---
"@lugos/core": minor
---

Images and files in messages (M20, ADR 0025).

- `ImagePart` (`image/png`, `image/jpeg`, `image/gif`, `image/webp`) and `FilePart` (`application/pdf`, optional `filename`), each with padded base64 `data` or an absolute `https:` `url` without userinfo; `ContentPart` is a text, image or file part. `UserMessage.content` takes content parts; assistant and system messages stay text.
- `agent.run(input)` takes a `RunInput`: a string, as before, or the parts of the user message. A faulty part throws `LugosConfigError` naming the part and its rule, before any model call. lugos never fetches a URL: the provider does, and URLs and inline bytes persist in checkpoints, run records, conversations and events.
- `toolContent(content, output?)` and `isToolContent(value)`: a tool gives the model text, images or PDFs, inline only, besides its JSON `output` (default `null`). The result has the new kind `content`, with `output` and `content`; a durable run journals it as the new outcome `attached`. A `url` part, a faulty part or tool content from the end tool gives `tool_failed`.
- `budget.mediaTokens` and `MEDIA_TOKENS` (2,000): the input bound counts each media part as that many tokens instead of its base64 `data`, an estimate. `requestByteLength(request, { mediaTokens })` takes the same option.

**Upgrading from 0.9:** `ConversationExchange.input` and the conversation input of `SerializedRunState` are a `RunInput`, so a `ConversationStore` typed `input: string` stops compiling (a store that persists JSON needs no other change). Code that reads `kind` of a `ToolResult` or `type` of a journal outcome meets one more member. A state or record holding a media part or tool content does not resume in a release before this one, nor in the Python and Rust ports until they implement it (they refuse it).
