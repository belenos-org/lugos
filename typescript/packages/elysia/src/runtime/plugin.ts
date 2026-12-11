// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The Elysia plugin (ADR 0006, section 5): the routes of `router.ts` as Elysia routes.
import { Elysia } from 'elysia'
import { type LugosOptions, routesOf } from './router.ts'

/**
 * Returns an Elysia plugin serving each agent at `POST <prefix>/agents/<name>/runs` over AG-UI
 * (a new run, or a resume when the body has `resume` entries; 404 for an unknown name) and, with
 * `approvals`, the actor's queue at `GET <prefix>/approvals`. It keeps no state of its own and
 * makes no network call: the approval store is the caller's adapter. Throws `LugosConfigError`
 * for a missing approvals hook, an `onRefusal` that is not a function or two agents with the
 * same name.
 */
export function lugos<Context = unknown>(options: LugosOptions<Context>): Elysia<string> {
  const { prefix = '' } = options
  const { run, queue } = routesOf(options)
  const app = new Elysia({ prefix }).post(
    '/agents/:name/runs',
    ({ params, request }) => run(params.name, request),
    { parse: 'none' },
  )
  return queue === undefined ? app : app.get('/approvals', ({ request }) => queue(request))
}
