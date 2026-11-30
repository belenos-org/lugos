// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Summaries validated by an editor: an Elysia app serving one agent over AG-UI. The agent drafts
// a summary and asks to publish it; `publishSummary` has the effect `write` and needs approval,
// so the run stops on an interrupt. The editor answers from an A2UI approval surface, and the
// answer resumes the run. Every adapter (model, approval store, clock, session, publisher) is the
// caller's: this file makes no network call of its own.
import { checkMessages } from '@lugos/a2ui'
import type { AguiActivity, AguiMessage } from '@lugos/ag-ui'
import {
  type Agent,
  type AgentConfig,
  type AgentEvent,
  type ApprovalStore,
  type Clock,
  defineAgent,
  type ModelPort,
} from '@lugos/core'
import { lugos } from '@lugos/elysia'
import { createApprovals } from '@lugos/hitl'
import { defineTool } from '@lugos/tools'
import { Elysia } from 'elysia'
import { z } from 'zod'
import { catalog } from './catalog.ts'
import { approvalSurface, viewOf } from './surface.ts'

/** The name of the tool that publishes a summary. */
export const PUBLISH_TOOL = 'publishSummary'

/** The role that may answer, and the one every request is assigned to. */
export const EDITOR = 'editor'

/** How long an editor has to answer: seven days. */
export const REVIEW_TTL_MS = 7 * 86_400_000

/** Publishes a summary through the caller's publisher, once an editor approved it. */
export function publishSummaryTool(publish: (summary: string) => unknown) {
  return defineTool({
    name: PUBLISH_TOOL,
    description: 'Publishes the summary of the article. An editor validates it first.',
    input: z.object({ summary: z.string().min(1) }),
    effect: 'write',
    needsApproval: true,
    execute: async ({ summary }) => {
      await publish(summary)
      return 'published'
    },
  })
}

export const INSTRUCTIONS =
  'Summarize the article in two sentences, then call publishSummary with the summary. If the call is denied, end with one sentence that gives the reason.'

/** The summary agent; `publish` is the caller's publisher, for example its content system. */
export function summaryAgent(
  options: {
    readonly model: ModelPort
    readonly publish: (summary: string) => unknown
  } & Partial<Pick<AgentConfig, 'clock' | 'ids'>>,
): Agent<unknown, string> {
  const { model, publish, ...rest } = options
  return defineAgent({
    name: 'summarizer',
    instructions: INSTRUCTIONS,
    model,
    tools: [publishSummaryTool(publish)],
    budget: { maxSteps: 4 },
    ...rest,
  })
}

/**
 * The approval surface of an `interrupt` event on `publishSummary`, as an A2UI activity. Any
 * other event, or a surface that fails `checkMessages`, gives nothing: an invalid interface
 * never reaches a renderer.
 */
export function approvalActivity(event: AgentEvent): AguiActivity | undefined {
  if (event.type !== 'interrupt' || event.request.call?.name !== PUBLISH_TOOL) return undefined
  const payload = approvalSurface(viewOf(event.request))
  if (checkMessages(catalog, payload.a2ui_operations).length > 0) return undefined
  return {
    messageId: `approval-${event.request.requestId}`,
    activityType: 'a2ui-surface',
    content: payload,
    replace: true,
  }
}

/** The text of the last user message: the article to summarize. */
function lastUserText(messages: readonly AguiMessage[]): string | undefined {
  const last = messages.findLast((message) => message.role === 'user')
  return typeof last?.content === 'string' && last.content.trim() !== '' ? last.content : undefined
}

/**
 * The Elysia app: `POST /agents/summarizer/runs` over AG-UI, and `GET /approvals`, the editor's
 * queue. `roleOf` is the application's session: the caller's role, or undefined when the
 * request is not authenticated. A new run needs a session (401 otherwise): the plugin also
 * resolves the actor of the request that raised an interrupt, and would record nothing for an
 * anonymous one. Only an `editor` may answer; each request is assigned to `editor` for
 * `REVIEW_TTL_MS`, by the times of `clock`.
 */
export function summaryApp(options: {
  readonly agent: Agent<unknown>
  readonly store: ApprovalStore
  readonly clock: Clock
  readonly roleOf: (request: Request) => string | undefined
}) {
  const { agent, store, clock, roleOf } = options
  return new Elysia().use(
    lugos({
      agents: { summarizer: agent },
      start: ({ request, body, resuming }) => {
        if (resuming) return {}
        if (roleOf(request) === undefined) return new Response(null, { status: 401 })
        const input = lastUserText(body.messages)
        return input === undefined
          ? new Response('An article to summarize is required.', { status: 400 })
          : { input }
      },
      approvals: {
        desk: createApprovals({ store, clock }),
        actor: (request) => roleOf(request) ?? new Response(null, { status: 401 }),
        canAnswer: (actor) => actor === EDITOR,
        assign: () => ({ assignees: [EDITOR], ttlMs: REVIEW_TTL_MS }),
      },
      activities: approvalActivity,
    }),
  )
}
