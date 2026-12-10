// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// `media/context.json` (ADR 0025 §7 and §9, ADR 0026 §5; FR-PMD10).
//
// `redaction`: `redactMessages(messages, redact)`, where `redact` replaces `find` with `replace`;
// `redacted` is what it returns and `seen` each text and place `redact` received, in order.
//
// `compaction`: runs (`support.ts`) with `compaction` as their only middleware, its trigger
// always true, `keepSteps` and `chunkSteps` as given, a fresh memo, and `mediaTokens` as given
// (`null`: the option left out, so `MEDIA_TOKENS`); `summarize` returns `summary <n>` for its
// n-th head, with no usage. `tools` is the tools of each request; `triggers` lists each
// `{ messages, requestBytes }` the trigger received, `heads` each head `summarize` received and
// `requests` the messages of each request the model received. `requestBytes` is the JSON bytes
// of `{ messages, tools }` with each media part's `data` left out, plus `mediaTokens` per media
// part: a URL part's own bytes count, the base64 never does.
import { compaction, redactMessages } from '@lugos/context'
import type { ImagePart, Message, ModelStreamPart } from '@lugos/core'
import { fakeModel } from '@lugos/testing'
import { agentOf, type MediaRun, PNG, text } from './support.ts'

const MARK = 'K-7731'
const PDF_BY_URL = {
  type: 'file',
  mediaType: 'application/pdf',
  filename: `${MARK}.pdf`,
  url: `https://files.example.test/${MARK}.pdf`,
} as const
const pixel: ImagePart = PNG

const MESSAGES: readonly Message[] = [
  { role: 'user', content: [text(`Read ${MARK}.`), pixel, PDF_BY_URL] },
  {
    role: 'tool',
    content: [
      {
        type: 'tool-result',
        callId: 'c1',
        name: 'scan',
        kind: 'content',
        output: { order: MARK },
        content: [text(`Scan of ${MARK}.`), pixel],
      },
    ],
  },
]

const step = (n: number): ModelStreamPart[] => [
  { type: 'tool-call', callId: `c${n}`, name: 'lookup', input: JSON.stringify({ n }) },
  { type: 'finish', finishReason: { unified: 'tool-calls' } },
]
const RUN: MediaRun = {
  agent: {
    name: 'researcher',
    instructions: 'Find the record.',
    budget: { maxSteps: 4 },
    tools: [
      {
        name: 'lookup',
        description: 'Looks up a record.',
        inputSchema: { type: 'object' },
        effect: 'read',
        calls: {
          c1: { value: 'record {"n":1}' },
          c2: { value: 'record {"n":2}' },
          c3: { content: [text('Scan 3.'), PNG], output: 'record {"n":3}' },
        },
      },
    ],
    clock: { start: 0, step: 1 },
  },
  model: {
    id: 'scripted:compaction',
    turns: [
      step(1),
      step(2),
      step(3),
      [
        { type: 'text-delta', delta: 'Found it.' },
        { type: 'finish', finishReason: { unified: 'stop' } },
      ],
    ],
  },
  ids: { prefix: 'run-' },
  input: [
    text('Find the record in this scan.'),
    PNG,
    { type: 'file', mediaType: 'application/pdf', url: 'https://files.example.test/order.pdf' },
  ],
}

async function compacted(mediaTokens: number | null) {
  const triggers: { messages: readonly Message[]; requestBytes: number }[] = []
  const heads: (readonly Message[])[] = []
  const model = fakeModel(RUN.model.turns, { id: RUN.model.id })
  const middleware = compaction({
    trigger: ({ messages, requestBytes }) => {
      triggers.push({ messages, requestBytes })
      return true
    },
    summarize: async (head) => {
      heads.push(head)
      return { text: `summary ${heads.length}` }
    },
    keepSteps: 1,
    chunkSteps: 1,
    memo: new Map(),
    ...(mediaTokens !== null && { mediaTokens }),
  })
  const result = await agentOf(RUN, [middleware], model).run(RUN.input).result
  if (result.stopReason !== 'end') throw new Error(`context: compaction ${result.stopReason}`)
  if (heads.length === 0) throw new Error('context: nothing compacted')
  return {
    name: mediaTokens === null ? 'the default mediaTokens' : `mediaTokens ${mediaTokens}`,
    mediaTokens,
    keepSteps: 1,
    chunkSteps: 1,
    run: RUN,
    tools: model.requests[0]?.tools ?? [],
    triggers: JSON.parse(JSON.stringify(triggers)),
    heads: JSON.parse(JSON.stringify(heads)),
    requests: JSON.parse(JSON.stringify(model.requests.map((request) => request.messages))),
  }
}

/** The fixture file. */
export async function contextFile(pin: string) {
  const seen: [string, string][] = []
  const redact = { find: MARK, replace: '[id]' }
  const redacted = redactMessages(MESSAGES, (value, where) => {
    seen.push([value, where])
    return value.replaceAll(redact.find, redact.replace)
  })
  return {
    fixture: 'media-context',
    version: 1,
    pin,
    redaction: {
      source: 'packages/context/test/unit/media-redaction.test.ts',
      ...redact,
      messages: MESSAGES,
      redacted,
      seen,
    },
    compaction: {
      source: 'packages/context/test/acceptance/media-compaction.test.ts',
      cases: [await compacted(null), await compacted(500)],
    },
  }
}
