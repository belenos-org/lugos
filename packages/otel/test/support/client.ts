// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The in-process AG-UI client of FR-OT5, copied from the ag-ui package's test support: the
// official client posts to a handler through its `fetch` option, with no socket, validates each
// event and the sequence, and rejects on any verification error. The global fetch is untouched.
import { HttpAgent } from '@ag-ui/client'

/** A request handler, such as the one `aguiHandler` returns. */
export type Handler = (request: Request) => Promise<Response>

/** Runs the official client against `handler` with one user message; returns the event types. */
export async function runClient(
  handler: Handler,
  ids: { readonly threadId: string; readonly runId: string },
  text = 'Hello',
): Promise<readonly string[]> {
  const agent = new HttpAgent({
    url: 'http://lugos.test/agents/reader/runs',
    threadId: ids.threadId,
    fetch: (url, init) => handler(new Request(url, init)),
  })
  agent.messages.push({ id: 'user-1', role: 'user', content: text })
  const types: string[] = []
  const failures: Error[] = []
  await agent.runAgent(
    { runId: ids.runId },
    {
      onEvent: ({ event }) => {
        types.push(event.type)
      },
      onRunFailed: ({ error }) => {
        failures.push(error)
      },
    },
  )
  if (failures.length > 0) throw failures[0]
  return types
}
