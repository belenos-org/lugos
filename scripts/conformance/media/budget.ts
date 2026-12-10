// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// `media/budget.json` (ADR 0025 §9, ADR 0026 §5; FR-PMD5): the input bound with media.
//
// `byteLengths`: the requests (without their signal) a scripted run sends, with media in its
// input and in tool content; `byDefault` is `requestByteLength(request)` and `lengths` gives it
// for `mediaTokens` 0, 2,000 and 6,000. `mediaTokens` is the reference's `MEDIA_TOKENS`.
//
// `runs`: FR-MED18's runs, as data (`support.ts`). A part whose `data` is `{ "$payload": name }`
// stands for the text of `payloads[name]`, `repeat` written `times` times (its `length` and the
// `sha256` of its UTF-8 given to check it): the fixture never holds the 1 MB payload itself
// (NFR-PMD3). `modelCalls` is how many model calls the run made, `lengths` the
// `requestByteLength` of each request with the budget's `mediaTokens` (the default when absent),
// and `last` the run's last event. The runs whose names say "exactly" and "one fewer" give
// `maxInputTokens` the tokens the first model call reported (10) plus the second request's
// length, and one less.
import {
  type AgentEvent,
  type Budget,
  MEDIA_TOKENS,
  type ModelRequest,
  requestByteLength,
} from '@lugos/core'
import { fakeModel } from '@lugos/testing'
import {
  agentOf,
  type MediaRun,
  PDF,
  PNG,
  sha256,
  stubTool,
  text,
  textReply,
  toolReply,
} from './support.ts'

const SOURCE = 'packages/core/test/unit/media-input.test.ts'

/** 1,048,578 bytes once decoded: lugos never decodes them. */
const PAYLOADS = { 'png-1mb': { repeat: 'AAAA', times: 349_526 } } as const
const BIG = { $payload: 'png-1mb' } as const
const payload = () => PAYLOADS['png-1mb'].repeat.repeat(PAYLOADS['png-1mb'].times)

/** The run whose requests `byteLengths` holds: every part form in the input and tool content. */
const LENGTHS_RUN: MediaRun = {
  agent: {
    name: 'reader',
    instructions: 'Describe what you see.',
    budget: { maxSteps: 3 },
    tools: [
      stubTool('snap', { 'call-1': { content: [text('Chart:'), PNG, PDF], output: { bars: 3 } } }),
      stubTool('count', { 'call-2': { value: 3 } }),
    ],
    clock: { start: 0, step: 1 },
  },
  model: {
    id: 'scripted:lengths',
    turns: [toolReply('call-1', 'snap', {}), toolReply('call-2', 'count', {}), textReply('Done.')],
  },
  ids: { prefix: 'run-' },
  input: [
    text('Describe these.'),
    PNG,
    { type: 'image', mediaType: 'image/webp', url: 'https://example.test/a.webp?sig=x' },
    PDF,
    { type: 'file', mediaType: 'application/pdf', url: 'https://example.test/r.pdf' },
  ],
}

type Run = Omit<MediaRun, 'input' | 'agent'> & {
  readonly agent: Omit<MediaRun['agent'], 'budget' | 'tools'> & {
    readonly budget: Budget
    readonly tools: readonly unknown[]
  }
  readonly input: unknown
}

const look = stubTool('look', { 'call-1': { value: 'seen' } })
const chart = (data: unknown) => ({
  ...stubTool('chart', {}),
  calls: {
    'call-1': { content: [{ type: 'image', mediaType: 'image/png', data }], output: { bars: 3 } },
  },
})

/** FR-MED18's first run: one inline 1 MB PNG in the input. */
const inputRun = (budget: Omit<Budget, 'maxSteps'>): Run => ({
  agent: {
    name: 'a',
    budget: { maxSteps: 2, ...budget },
    tools: [look],
    clock: { start: 0, step: 1 },
  },
  model: { id: 'scripted:budget', turns: [toolReply('call-1', 'look', {}), textReply('A chart.')] },
  ids: { prefix: 'run-' },
  input: [text('What is this?'), { type: 'image', mediaType: 'image/png', data: BIG }],
})

/** FR-MED18's second run: a tool returning tool content with an inline 1 MB PNG. */
const contentRun = (maxInputTokens: number): Run => ({
  agent: {
    name: 'a',
    budget: { maxSteps: 2, maxInputTokens, mediaTokens: 300 },
    tools: [chart(BIG)],
    clock: { start: 0, step: 1 },
  },
  model: {
    id: 'scripted:budget',
    turns: [toolReply('call-1', 'chart', {}), textReply('Three bars.')],
  },
  ids: { prefix: 'run-' },
  input: 'Draw it.',
})

/** `value` with each `{ $payload }` replaced by its text. */
function resolved(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(resolved)
  if (typeof value !== 'object' || value === null) return value
  if ('$payload' in value) return payload()
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, resolved(item)]))
}

const withoutSignal = ({ signal: _, ...request }: ModelRequest) => request

/** Runs `run`: its model calls, the length of each request and its last event. */
async function outcome(run: Run) {
  const setup: MediaRun = JSON.parse(JSON.stringify(resolved(run)))
  const model = fakeModel(setup.model.turns, { id: setup.model.id })
  const events: AgentEvent[] = []
  for await (const event of agentOf(setup, [], model).run(setup.input)) events.push(event)
  const { mediaTokens } = setup.agent.budget
  const options = mediaTokens === undefined ? {} : { mediaTokens }
  return {
    modelCalls: model.requests.length,
    lengths: model.requests.map((request) => requestByteLength(withoutSignal(request), options)),
    last: events.at(-1),
  }
}

/** The fixture file. */
export async function budgetFile(pin: string) {
  const model = fakeModel(LENGTHS_RUN.model.turns, { id: LENGTHS_RUN.model.id })
  const result = await agentOf(LENGTHS_RUN, [], model).run(LENGTHS_RUN.input).result
  if (result.stopReason !== 'end') throw new Error(`budget: the lengths run ${result.stopReason}`)
  const byteLengths = model.requests.map((request, index) => {
    const sent = withoutSignal(request)
    return {
      name: `request ${index + 1} of the lengths run`,
      request: sent,
      byDefault: requestByteLength(sent),
      lengths: [0, 2000, 6000].map((mediaTokens) => ({
        mediaTokens,
        length: requestByteLength(sent, { mediaTokens }),
      })),
    }
  })
  if (!byteLengths.some(({ request }) => request.messages.some((m) => m.role === 'tool'))) {
    throw new Error('budget: no request holds tool content')
  }

  const runs: { name: string; run: Run; modelCalls: number; lengths: number[]; last: unknown }[] =
    []
  const add = async (name: string, run: Run) => {
    const { modelCalls, lengths, last } = await outcome(run)
    runs.push({ name, run, modelCalls, lengths, last })
    return lengths
  }
  const [, second = 0] = await add(
    'maxInputTokens 5,000, one inline 1 MB PNG, the default mediaTokens',
    inputRun({ maxInputTokens: 5000 }),
  )
  await add('exactly the tokens left', inputRun({ maxInputTokens: 10 + second }))
  await add('one fewer', inputRun({ maxInputTokens: 10 + second - 1 }))
  await add(
    'the same with mediaTokens 6,000',
    inputRun({ maxInputTokens: 5000, mediaTokens: 6000 }),
  )
  const [, bound = 0] = await add(
    'tool content with an inline 1 MB PNG, mediaTokens 300',
    contentRun(5000),
  )
  await add('tool content, exactly the tokens left', contentRun(10 + bound))
  await add('tool content, one fewer', contentRun(10 + bound - 1))

  const data = payload()
  return {
    fixture: 'media-budget',
    version: 1,
    pin,
    source: SOURCE,
    mediaTokens: MEDIA_TOKENS,
    payloads: Object.fromEntries(
      Object.entries(PAYLOADS).map(([name, recipe]) => [
        name,
        { ...recipe, length: data.length, sha256: sha256(data) },
      ]),
    ),
    byteLengths,
    runs,
  }
}
