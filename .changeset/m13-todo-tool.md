---
"@lugos/tools": minor
---

A todo tool (M13, ADR 0016, section 10).

- `todoTool(options?)` returns `{ tool, middleware }`: an opt-in planning tool, `effect: 'read'` and idempotent, named `write_todos` by default, whose input is the whole list `{ todos: [{ content, status }] }` and whose result is the validated list; each call replaces the list, which lives only in tool results. A `status` other than `pending`, `in_progress` or `completed`, or an empty `content`, gives `input_invalid`.
- The middleware denies every call to the tool when one reply holds more than one.
