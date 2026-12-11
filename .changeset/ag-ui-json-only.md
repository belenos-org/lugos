---
"@lugos/ag-ui": minor
"@lugos/elysia": minor
---

A run or a resume must be posted as `application/json` (ADR 0006, amendment of 12 December 2026): `aguiHandler`, and so the Elysia plugin, answers 415 to any other `content-type`, or to none, before it reads the body or calls a hook. A page on another site can make a browser send the other types with the user's cookies and no CORS preflight.

**Upgrading from 0.9:** a client that posts a run without `content-type: application/json`, such as `fetch` with a string body and no header, now gets 415; add the header. The official AG-UI client already sends it.
