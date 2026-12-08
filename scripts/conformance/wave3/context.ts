// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The context fixtures (ADR 0021, section 3; FR-PRT4, FR-PRT5): prepared requests before and
// after `compaction` (`context/compaction.json`) and `redaction` (`context/redaction.json`), in
// scripted runs whose requests the reference core builds. Each case's `setup` is a run in the
// vocabulary of `runs.ts`; the agent's middleware is the stub decisions, then the middleware
// under test, which is the only `prepareModel` hook. Each entry of `calls` is one model call, in
// order: `before`, the `JSON.stringify` of the prepared request the hook receives, and `after`,
// of the request it returns.
//
// Compaction: `options` gives `keepSteps`, `chunkSteps`, `namespace` (or null) and the trigger
// `requestBytesAtLeast`, which holds when `requestBytes` (the UTF-8 length of `before`) is at
// least that; `summarize` returns `<summary> (<n> messages)` for a head of n messages, with no
// usage, and the memo is an empty map for the run. `memoKey` is the key the memo was asked for
// (null when the trigger did not hold or the cut held no step), `head` the text it hashes,
// `JSON.stringify([namespace, head])`, and `summarized` whether `summarize` ran (a memo miss).
//
// Redaction: `redact` replaces each of `markers` in a text with `[<where>]`, where is `user`,
// `assistant`, `tool.arguments` or `tool.result`.
//
// Every caller JSON value has sorted keys, but in the case marked `d9` (D-9).
import { createHash } from 'node:crypto'
import { compaction, type RedactWhere, redaction } from '@lugos/context'
import type { JsonValue, Middleware, ModelStreamPart, PreparedRequest } from '@lugos/core'
import {
  agentOf,
  modelOf,
  type RunSetup,
  type StubTool,
  text,
  textReply,
  toolReply,
} from './runs.ts'

const sha256 = (value: string) => createHash('sha256').update(value, 'utf8').digest('hex')
const utf8 = new TextEncoder()

type CompactionOptions = {
  readonly requestBytesAtLeast: number
  readonly keepSteps: number
  readonly chunkSteps: number
  readonly namespace: string | null
  readonly summary: string
}
type CompactionCall = {
  readonly before: string
  readonly requestBytes: number
  readonly memoKey: string | null
  readonly head: string | null
  readonly summarized: boolean
  readonly after: string
}
type RedactionCall = { readonly before: string; readonly after: string }

/** A `read` tool whose calls `call-<n>` return `outputs[n - 1]`. */
const notes = (
  outputs: readonly JsonValue[],
  schema?: { readonly [key: string]: JsonValue },
): StubTool => ({
  name: 'notes',
  description: 'Reads a note.',
  inputSchema: schema ?? { properties: { page: { type: 'integer' } }, type: 'object' },
  effect: 'read',
  calls: Object.fromEntries(outputs.map((value, index) => [`call-${index + 1}`, { value }])),
})

/** A turn that streams provider data, then calls `notes` on `page`. */
const withProviderData = (callId: string, page: number): ModelStreamPart[] => [
  { type: 'provider-data', source: 'scripted', data: { reasoning: `step ${page}` } },
  ...toolReply(callId, 'notes', { page }),
]

/** A run whose model reads `pages` notes, one per step, then answers. */
function readingRun(
  id: string,
  outputs: readonly JsonValue[],
  options: {
    readonly providerData?: boolean
    readonly schema?: { readonly [key: string]: JsonValue }
  } = {},
): RunSetup {
  const turns = outputs.map((_, index) =>
    options.providerData
      ? withProviderData(`call-${index + 1}`, index + 1)
      : toolReply(`call-${index + 1}`, 'notes', { page: index + 1 }),
  )
  return {
    agent: {
      name: 'reader',
      instructions: 'Summarise the notes.',
      budget: { maxSteps: outputs.length + 2 },
      tools: [notes(outputs, options.schema)],
      clock: { start: 1_000, step: 1 },
    },
    model: { id, turns: [...turns, textReply('Done.')] },
    ids: { prefix: 'run-' },
    input: 'Read the notes, then summarise them.',
  }
}

const pages = (count: number) =>
  Array.from({ length: count }, (_, index) => ({ page: index + 1, text: `Note ${index + 1}.` }))

const COMPACTIONS: readonly {
  readonly name: string
  readonly d9: boolean
  readonly options: CompactionOptions
  readonly setup: RunSetup
}[] = [
  {
    name: 'keepSteps 2, chunkSteps 2: untriggered, a cut too short, cuts, a memo hit',
    d9: false,
    options: {
      requestBytesAtLeast: 900,
      keepSteps: 2,
      chunkSteps: 2,
      namespace: null,
      summary: 'The notes so far',
    },
    setup: readingRun('scripted:compaction', pages(6)),
  },
  {
    name: 'keepSteps 1, chunkSteps 3, a namespace, provider data dropped from the tail',
    d9: false,
    options: {
      requestBytesAtLeast: 0,
      keepSteps: 1,
      chunkSteps: 3,
      namespace: 'tenant-a',
      summary: 'Earlier notes',
    },
    setup: readingRun('scripted:provider-data', pages(5), { providerData: true }),
  },
  {
    name: 'tool outputs and a schema whose keys are not sorted (D-9)',
    d9: true,
    options: {
      requestBytesAtLeast: 0,
      keepSteps: 1,
      chunkSteps: 1,
      namespace: null,
      summary: 'Unsorted notes',
    },
    setup: readingRun(
      'scripted:unsorted',
      [
        { text: 'Note 1.', page: 1 },
        { text: 'Note 2.', page: 2, meta: { z: true, a: false } },
        { text: 'Note 3.', page: 3 },
      ],
      { schema: { type: 'object', properties: { page: { type: 'integer' } } } },
    ),
  },
]

/** The model calls of `setup` with `middleware` as its only `prepareModel` hook, recorded. */
async function prepared<Call>(
  setup: RunSetup,
  middleware: Middleware,
  record: (before: string, after: string) => Call,
): Promise<Call[]> {
  const calls: Call[] = []
  const hook = middleware.prepareModel
  if (hook === undefined) throw new Error('no prepareModel hook')
  const recorded: Middleware = {
    async prepareModel(ctx, request: PreparedRequest) {
      const before = text(request)
      const after = await hook(ctx, request)
      calls.push(record(before, text(after)))
      return after
    },
  }
  const agent = agentOf(setup.agent, modelOf(setup.model), setup.ids.prefix, [recorded])
  const result = await agent.run(setup.input).result
  if (result.stopReason !== 'end') throw new Error(`run ${setup.model.id}: ${result.stopReason}`)
  return calls
}

/** The compaction file. */
export async function compactionFile(pin: string) {
  const cases = []
  for (const { name, d9, options, setup } of COMPACTIONS) {
    const memo = new Map<string, string>()
    let asked: { key: string | null; head: string | null; summarized: boolean } = {
      key: null,
      head: null,
      summarized: false,
    }
    const heads = new Map<string, string>()
    const middleware = compaction({
      trigger: ({ requestBytes }) => requestBytes >= options.requestBytesAtLeast,
      keepSteps: options.keepSteps,
      chunkSteps: options.chunkSteps,
      ...(options.namespace !== null && { namespace: options.namespace }),
      memo: {
        get(key) {
          asked = { key, head: heads.get(key) ?? null, summarized: false }
          return memo.get(key)
        },
        set: (key, value) => memo.set(key, value),
      },
      async summarize(head) {
        const headText = text([options.namespace, head])
        if (asked.key === null || sha256(headText) !== asked.key) {
          throw new Error(`${name}: the head summarised is not the memo key's`)
        }
        heads.set(asked.key, headText)
        asked = { ...asked, head: headText, summarized: true }
        return { text: `${options.summary} (${head.length} messages)` }
      },
    })
    const calls = await prepared(setup, middleware, (before, after): CompactionCall => {
      const call = {
        before,
        requestBytes: utf8.encode(before).length,
        memoKey: asked.key,
        head: asked.head,
        summarized: asked.summarized,
        after,
      }
      asked = { key: null, head: null, summarized: false }
      return call
    })
    if (!calls.some((call) => call.summarized) || !calls.some((call) => call.memoKey === null)) {
      throw new Error(`${name}: no cut, or no call left whole`)
    }
    cases.push({ name, d9, options, setup, calls })
  }
  return {
    fixture: 'compaction',
    version: 1,
    pin,
    source: 'packages/context/test/acceptance/compaction.test.ts',
    title:
      'FR-CTX12: given compaction with a trigger false for 4 steps then true, keepSteps 2, chunkSteps 3, a counting summarize and a Map memo, assistant messages carrying provider data, then two namespaces sharing one memo, when a run of 10 steps is made and then a second run with the same memo and transcript, then the requests are unchanged while the trigger is false or the head is empty, then [system, summary, …tail] with the head cut at floor((S − 2) / 3) × 3 units, no provider data in the tail, the summarizer called only when the head grows, the prefix identical between moves, no summarizer call in the second run, and one summary per namespace',
    cases,
  }
}

const MARKERS = ['ana@example.org', '555-0100']

const REDACTIONS: readonly {
  readonly name: string
  readonly d9: boolean
  readonly setup: RunSetup
}[] = [
  {
    name: 'markers in the system message, the input, tool arguments, tool results and the reply',
    d9: false,
    setup: {
      agent: {
        name: 'mailer',
        instructions: 'Never write to ana@example.org without asking.',
        budget: { maxSteps: 4 },
        tools: [
          {
            name: 'send',
            description: 'Sends a message.',
            inputSchema: {
              properties: { body: { type: 'string' }, to: { type: 'string' } },
              type: 'object',
            },
            effect: 'read',
            calls: {
              'call-1': {
                value: { delivered: ['ana@example.org'], phone: '555-0100', retries: 0 },
              },
            },
          },
        ],
        clock: { start: 1_000, step: 1 },
      },
      model: {
        id: 'scripted:redaction',
        turns: [
          [
            { type: 'text-delta', delta: 'Writing to ana@example.org.' },
            {
              type: 'tool-call',
              callId: 'call-1',
              name: 'send',
              input:
                '{"body": {"lines": ["Call 555-0100"], "urgent": true}, "to": "ana@example.org"}',
            },
            { type: 'finish', finishReason: { unified: 'tool-calls' } },
          ],
          textReply('Sent to ana@example.org.'),
        ],
      },
      ids: { prefix: 'run-' },
      input: 'Mail ana@example.org, phone 555-0100.',
    },
  },
  {
    name: 'a tool call whose input is not JSON',
    d9: false,
    setup: {
      agent: {
        name: 'mailer',
        budget: { maxSteps: 4 },
        tools: [
          {
            name: 'send',
            description: 'Sends a message.',
            inputSchema: { type: 'object' },
            effect: 'read',
            calls: { 'call-1': { value: 'sent' } },
          },
        ],
        clock: { start: 1_000, step: 1 },
      },
      model: {
        id: 'scripted:not-json',
        turns: [
          [
            { type: 'tool-call', callId: 'call-1', name: 'send', input: 'to ana@example.org' },
            { type: 'finish', finishReason: { unified: 'tool-calls' } },
          ],
          textReply('Done.'),
        ],
      },
      ids: { prefix: 'run-' },
      input: 'Mail ana@example.org.',
    },
  },
  {
    name: 'a tool error result whose message holds the markers',
    d9: false,
    setup: {
      agent: {
        name: 'mailer',
        budget: { maxSteps: 4 },
        tools: [
          {
            name: 'send',
            description: 'Sends a message.',
            inputSchema: { type: 'object' },
            effect: 'read',
            calls: {
              'call-1': {
                error: {
                  code: 'tool_failed',
                  message: 'No mailbox for ana@example.org; call 555-0100.',
                },
              },
            },
          },
        ],
        clock: { start: 1_000, step: 1 },
      },
      model: {
        id: 'scripted:tool-error',
        turns: [toolReply('call-1', 'send', { to: 'ana@example.org' }), textReply('Failed.')],
      },
      ids: { prefix: 'run-' },
      input: 'Mail ana@example.org.',
    },
  },
  {
    name: 'tool arguments and a tool result whose keys are not sorted (D-9)',
    d9: true,
    setup: {
      agent: {
        name: 'mailer',
        budget: { maxSteps: 4 },
        tools: [
          {
            name: 'send',
            description: 'Sends a message.',
            inputSchema: { type: 'object' },
            effect: 'read',
            calls: { 'call-1': { value: { to: 'ana@example.org', id: 7 } } },
          },
        ],
        clock: { start: 1_000, step: 1 },
      },
      model: {
        id: 'scripted:unsorted',
        turns: [
          toolReply('call-1', 'send', { to: 'ana@example.org', body: { z: '555-0100', a: 1 } }),
          textReply('Done.'),
        ],
      },
      ids: { prefix: 'run-' },
      input: 'Mail ana@example.org.',
    },
  },
]

/** The redaction file. */
export async function redactionFile(pin: string) {
  const redact = (value: string, where: RedactWhere) =>
    MARKERS.reduce((current, marker) => current.split(marker).join(`[${where}]`), value)
  const cases = []
  for (const { name, d9, setup } of REDACTIONS) {
    const calls = await prepared(
      setup,
      redaction(redact),
      (before, after): RedactionCall => ({
        before,
        after,
      }),
    )
    for (const { after } of calls) {
      const outputs = (JSON.parse(after) as PreparedRequest).messages.flatMap((message) =>
        message.role === 'tool' ? message.content.map((part) => text(part.output)) : [],
      )
      if (outputs.some((output) => MARKERS.some((marker) => output.includes(marker)))) {
        throw new Error(`${name}: a tool result still holds a marker`)
      }
    }
    cases.push({ name, d9, markers: MARKERS, setup, calls })
  }
  return {
    fixture: 'redaction',
    version: 1,
    pin,
    source: 'packages/context/test/acceptance/redaction.test.ts',
    title:
      "FR-CTX16: given redaction(redact) with a redact that replaces a marker and records where, and a transcript holding the marker in the system message, user text, assistant text, a tool call's input (as a string leaf and as an object key), a tool result's output, provider data and a tool description, when the request is prepared, then the model receives the marker replaced in user text, assistant text, the tool call's string leaf (its input still valid JSON) and the tool result; the system message, the object key, provider data and the tool spec are unchanged; state.messages still holds the marker; redactMessages gives the same messages",
    cases,
  }
}
