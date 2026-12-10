// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// `media/wire.json` (ADR 0026 §2; FR-PMD6): the wire values with media the reference writes, in
// the form of `fixtures/wire/` (`name`, and `json`, the value's canonical JSON), each with the
// reference type it reads as (`type`): user messages with each part form, an assistant message
// and a tool message whose result is tool content, the `tool.result` event of tool content, a
// journal entry with outcome `attached`, a conversation exchange whose input is parts, and the
// serialized states of M20's two media records. Each port reads every value and writes it back
// byte-equal as canonical JSON.
//
// `planted` lists values the reference never writes, each derived from a written one: a part
// with both `data` and `url`, one with neither, a part of type `audio`, a tool result of kind
// `x`. `field` names what makes it unreadable, as a path in the value (`content[1]`,
// `content[1].type`, `kind`); a port refuses each (D-2: `wire_invalid` naming the path in
// Python, an `Err` naming the field or variant in Rust).
import type { AgentEvent, Message, RunRecord } from '@lugos/core'
import { fakeModel } from '@lugos/testing'
import { canonicalize } from '../canonical.ts'
import { storedRun } from './store.ts'
import {
  agentOf,
  type MediaRun,
  PDF,
  PNG,
  stubTool,
  text,
  textReply,
  toolReply,
} from './support.ts'

const SOURCE = 'packages/core/test/acceptance/interrupt-resume.test.ts'

/** A run whose input holds every part form and whose tool returns tool content. */
const WIRE_RUN: MediaRun = {
  agent: {
    name: 'wire',
    budget: { maxSteps: 2 },
    tools: [
      stubTool('snap', { 'call-1': { content: [text('Chart:'), PNG, PDF], output: { bars: 3 } } }),
    ],
    clock: { start: 0, step: 1 },
  },
  model: {
    id: 'scripted:wire',
    turns: [toolReply('call-1', 'snap', {}), textReply('Three bars.')],
  },
  ids: { prefix: 'id-' },
  input: [
    text('Look at these.'),
    PNG,
    { type: 'image', mediaType: 'image/webp', url: 'https://example.test/a.webp?sig=x' },
    PDF,
    { type: 'file', mediaType: 'application/pdf', url: 'https://example.test/r.pdf' },
  ],
}

type Case = { readonly type: string; readonly name: string; readonly json: string }

/** The fixture file, given M20's two media records by name. */
export async function wireFile(pin: string, records: ReadonlyMap<string, RunRecord>) {
  const model = fakeModel(WIRE_RUN.model.turns, { id: WIRE_RUN.model.id })
  const events: AgentEvent[] = []
  for await (const event of agentOf(WIRE_RUN, [], model).run(WIRE_RUN.input)) events.push(event)
  const messages: readonly Message[] = model.requests.at(-1)?.messages ?? []
  const [user, assistant, tool] = messages
  const toolResult = events.find((event) => event.type === 'tool.result')
  if (user?.role !== 'user' || assistant?.role !== 'assistant' || tool?.role !== 'tool') {
    throw new Error('wire: the run did not send a user, an assistant and a tool message')
  }
  if (toolResult?.type !== 'tool.result' || toolResult.result.kind !== 'content') {
    throw new Error('wire: no tool.result of kind content')
  }
  const stored = await storedRun()
  const attached = stored.record.journal.find((entry) => entry.outcome?.type === 'attached')
  const [exchange] = stored.exchanges
  const storedUser = stored.record.state.messages.find((message) => message.role === 'user')
  if (attached === undefined || exchange === undefined || storedUser === undefined) {
    throw new Error('wire: the stored run lacks an attached entry, an exchange or a user message')
  }
  const cases: Case[] = []
  const add = (type: string, name: string, value: unknown) =>
    cases.push({ type, name, json: canonicalize(value) })
  add(
    'Message',
    'a user message with text, an inline image, an image URL, an inline PDF and a PDF URL',
    user,
  )
  add('Message', 'a user message with an image URL and an inline PDF with its filename', storedUser)
  add('Message', 'an assistant message calling the tool', assistant)
  add('Message', 'a tool message whose result is tool content', tool)
  add('ToolResult', 'a tool result of kind content', toolResult.result)
  add('AgentEvent', 'tool.result of kind content', toolResult)
  add('JournalEntry', 'an entry with outcome attached', attached)
  add('ConversationExchange', 'an exchange whose input is parts', exchange)
  for (const [name, record] of records) {
    add('SerializedRunState', `the state of media/${name}`, record.state)
  }

  const [, image] = user.content
  const planted: (Case & { readonly field: string })[] = []
  const plant = (type: string, name: string, field: string, value: unknown) =>
    planted.push({ type, name, field, json: canonicalize(value) })
  const withPart = (part: unknown) => ({ ...user, content: [user.content[0], part] })
  plant(
    'Message',
    'a part with both data and url',
    'content[1]',
    withPart({ ...image, url: 'https://example.test/a.png' }),
  )
  plant(
    'Message',
    'a part with neither data nor url',
    'content[1]',
    withPart({ type: 'image', mediaType: 'image/png' }),
  )
  plant(
    'Message',
    'a part of type audio',
    'content[1].type',
    withPart({ ...image, type: 'audio', mediaType: 'audio/wav' }),
  )
  plant('ToolResult', 'a tool result of kind x', 'kind', { ...toolResult.result, kind: 'x' })
  return { fixture: 'media-wire', version: 1, pin, source: SOURCE, cases, planted }
}
