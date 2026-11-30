---
'@lugos/elysia': minor
---

First `@lugos/elysia` API: `lugos({ agents, start, approvals, activities, prefix })` returns an Elysia plugin serving each agent over AG-UI at `POST <prefix>/agents/:name/runs` (new runs and resumes) and, with `approvals`, the actor's queue at `GET <prefix>/approvals`. Answers are written only by a resume, in a fixed order: the actor before any lookup, `canAnswer` (only `true` consents) for every entry, then `start`, and nothing is written until every check passed. Resumed runs are detached from the client, a partial resume lists the requests still pending, and `approvals` fails closed: a missing `actor`, `canAnswer` or `assign` throws `LugosConfigError`. Elysia `>=1.4.32 <2` is a peer dependency.
