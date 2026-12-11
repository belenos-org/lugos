---
"@lugos/elysia": minor
---

The plugin's routes without Elysia: `@lugos/elysia/router` exports `aguiRouter(options)`, which takes the plugin's options and returns `(request: Request) => Promise<Response>` for any server that takes a fetch handler (ADR 0006, amendment of 12 December 2026). The entry point never loads Elysia, whose peer dependency is now optional; an application that uses the plugin installs `elysia`, as the README says.
