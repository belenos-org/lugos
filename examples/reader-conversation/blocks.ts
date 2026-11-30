// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The fixed schema and the pure render of ADR 0006, section 7: the model fills the
// application's blocks, and `render` compiles them into one A2UI surface. The model never
// writes component trees, ids or bindings, and citations stay data that the grounding guard
// and the scorers read without parsing text.
import type { A2uiPayload } from '@lugos/a2ui'
import type { AgentEvent, AssistantMessage, JsonValue } from '@lugos/core'
import { z } from 'zod'
import { CATALOG_ID } from './catalog.ts'

/** The blocks of an answer: paragraphs, citations of retrieved passages, or an abstention. */
export const answerInput = z.object({
  blocks: z
    .array(
      z.discriminatedUnion('type', [
        z.object({ type: z.literal('paragraph'), text: z.string().min(1) }),
        z.object({ type: z.literal('citation'), passageId: z.string().min(1) }),
        z.object({ type: z.literal('abstention'), text: z.string().min(1) }),
      ]),
    )
    .min(1),
})

export type Block = z.infer<typeof answerInput>['blocks'][number]

/** The name of the tool that shows an answer, whose input is the blocks. */
export const ANSWER_TOOL = 'answer'

const COMPONENT = { paragraph: 'Paragraph', citation: 'Citation', abstention: 'Abstention' }

function component(block: Block, id: string): JsonValue {
  switch (block.type) {
    case 'citation':
      return { id, component: COMPONENT.citation, passageId: block.passageId }
    default:
      return { id, component: COMPONENT[block.type], text: block.text }
  }
}

/**
 * Compiles blocks into one `createSurface`: an `AnswerCard` root whose children are the blocks,
 * in order, with ids `b0`, `b1`, … The same blocks and ids always give the same payload.
 */
export function render(blocks: readonly Block[], ids: { readonly surfaceId: string }): A2uiPayload {
  const children = blocks.map((_, index) => `b${index}`)
  return {
    a2ui_operations: [
      {
        version: '1.0',
        createSurface: {
          surfaceId: ids.surfaceId,
          catalogId: CATALOG_ID,
          components: [
            { id: 'root', component: 'AnswerCard', children },
            ...blocks.map((block, index) => component(block, `b${index}`)),
          ],
        },
      },
    ],
  }
}

type Fields = { readonly [key: string]: unknown }
const isRecord = (value: unknown): value is Fields =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
const listOf = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : [])

function parsed(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

/**
 * The passage ids a reply cites: the `citation` blocks of its calls to the answer tool, read
 * whatever the rest of the input holds, so an otherwise invalid answer is still checked.
 */
export function citedInReply(reply: AssistantMessage): readonly string[] {
  return reply.content.flatMap((part) => {
    if (part.type !== 'tool-call' || part.name !== ANSWER_TOOL) return []
    const input = parsed(part.input)
    return listOf(isRecord(input) ? input.blocks : undefined).flatMap((block) =>
      isRecord(block) && block.type === 'citation' && typeof block.passageId === 'string'
        ? [block.passageId]
        : [],
    )
  })
}

/** The A2UI payloads the run showed: the `a2ui_operations` of each value result of the answer tool. */
export function shownPayloads(events: readonly AgentEvent[]): readonly unknown[] {
  return events.flatMap((event) => {
    if (event.type !== 'tool.result') return []
    const { name, kind, output } = event.result
    return name === ANSWER_TOOL && kind === 'value' && isRecord(output)
      ? [output.a2ui_operations]
      : []
  })
}

/** The components of every surface the run showed, one list per surface. */
export const shownSurfaces = (events: readonly AgentEvent[]): readonly (readonly Fields[])[] =>
  shownPayloads(events).flatMap((payload) =>
    listOf(payload).map((message) => {
      const surface = isRecord(message) ? message.createSurface : undefined
      return listOf(isRecord(surface) ? surface.components : undefined).filter(isRecord)
    }),
  )

/** The passage ids cited on the surfaces the run showed, in order. */
export const citedOnSurfaces = (events: readonly AgentEvent[]): readonly string[] =>
  shownSurfaces(events).flatMap((components) =>
    components.flatMap((item) =>
      item.component === 'Citation' && typeof item.passageId === 'string' ? [item.passageId] : [],
    ),
  )

/** The application's abstention rule: the last surface shown is an abstention. */
export const abstainedOnSurface = (events: readonly AgentEvent[]): boolean =>
  (shownSurfaces(events).at(-1) ?? []).some((item) => item.component === 'Abstention')
