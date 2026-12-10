// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The syntax rules of a run input's parts and the input-token bound with media (M20, ADR 0025 §6
// and §9). Each rule has an allowed and a refused example; a refused input throws before any event.
import { describe, expect, it } from 'vitest'
import type { AgentEvent, ContentPart, ModelRequest, RunInput, Tool } from '../../src/index.ts'
import {
  defineAgent,
  LugosConfigError,
  MEDIA_TOKENS,
  requestByteLength,
  toolContent,
} from '../../src/index.ts'
import {
  fixedClock,
  scriptedModel,
  sequentialIds,
  textTurn,
  toolTurn,
} from '../support/scripted-model.ts'

const PNG_DATA = 'iVBORw0KGgo='
const text: ContentPart = { type: 'text', text: 'Look:' }

/** Runs `parts` after a text part; returns the model calls and events, or the error thrown. */
async function attempt(part: unknown) {
  const model = scriptedModel([textTurn(['ok'])])
  const agent = defineAgent({
    name: 'a',
    model,
    budget: { maxSteps: 1 },
    clock: fixedClock(),
    ids: sequentialIds(),
  })
  const input: unknown = part === undefined ? [] : [text, part]
  try {
    const events: AgentEvent[] = []
    // @ts-expect-error: the input is built from untyped data on purpose
    const run = agent.run(input)
    for await (const event of run) events.push(event)
    return { calls: model.requests.length, events }
  } catch (error) {
    return { calls: model.requests.length, error }
  }
}

/** Expects every part to run, and every refused part to throw naming part 1 and its rule. */
async function rule(allowed: readonly unknown[], refused: readonly unknown[], message: string) {
  for (const part of allowed) {
    const outcome = await attempt(part)
    expect(outcome, JSON.stringify(part)).toMatchObject({ calls: 1 })
    expect(outcome.events?.at(-1), JSON.stringify(part)).toMatchObject({ stopReason: 'end' })
  }
  for (const part of refused) {
    const outcome = await attempt(part)
    expect(outcome.error, JSON.stringify(part)).toBeInstanceOf(LugosConfigError)
    expect(String(outcome.error), JSON.stringify(part)).toContain(`run input part 1: ${message}`)
    expect(outcome.calls, JSON.stringify(part)).toBe(0)
    expect(outcome.events, JSON.stringify(part)).toBeUndefined()
  }
}

const image = (mediaType: string) => ({ type: 'image', mediaType, data: PNG_DATA })
const file = (mediaType: string) => ({ type: 'file', mediaType, data: PNG_DATA })

describe('run input parts', () => {
  it('FR-MED2: given the four image types as image and application/pdf as file, then image/svg+xml, image/bmp, application/pdf as image, image/png as file, text/plain as file and an empty media type, when agent.run(parts) is called, then the allowed parts run, and each refused one throws LugosConfigError naming the part index and the rule, with no event and no model call', async () => {
    const allowed = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'].map(image)
    await rule(
      [...allowed, file('application/pdf')],
      [image('image/svg+xml'), image('image/bmp'), image('application/pdf'), image('')],
      "an image's mediaType must be image/png, image/jpeg, image/gif or image/webp, not ",
    )
    await rule(
      [],
      [file('image/png'), file('text/plain'), file('')],
      "a file's mediaType must be application/pdf, not ",
    )
    await rule(
      [],
      [{ type: 'audio', mediaType: 'audio/wav', data: PNG_DATA }],
      'type must be text, image or file',
    )
  })

  it('FR-MED3: given data iVBORw0KGgo= and AAAA, then an empty string, a newline inside, a data:image/png;base64, prefix, the URL-safe -_ and AAA without padding, when agent.run(parts) is called, then the first two run and each other one throws LugosConfigError naming the part index and the rule, with no event and no model call', async () => {
    const data = (value: string) => ({ type: 'image', mediaType: 'image/png', data: value })
    await rule(
      [data('iVBORw0KGgo='), data('AAAA')],
      [
        data(''),
        data('iVBO\nRw0KGgo='),
        data(`data:image/png;base64,${PNG_DATA}`),
        data('ab-_'),
        data('AAA'),
      ],
      'data must be padded base64 (RFC 4648 §4) with no whitespace and no data: prefix',
    )
  })

  it('FR-MED4: given https://example.test/a.png?sig=x, then http:, data:, file: and relative URLs, a URL with userinfo, both data and url, neither, an empty list and an empty filename, when agent.run(parts) is called, then the first runs and each other one throws LugosConfigError naming the part index and the rule, with no event and no model call', async () => {
    const url = (value: string) => ({ type: 'image', mediaType: 'image/png', url: value })
    await rule(
      [url('https://example.test/a.png?sig=x')],
      [
        url('http://example.test/a.png'),
        url('data:image/png;base64,AAAA'),
        url('file:///a.png'),
        url('/a.png'),
      ],
      'url must be an absolute https: URL',
    )
    await rule(
      [],
      [url('https://u:p@example.test/a.png'), url('https://u@example.test/a.png')],
      'url must hold no user or password',
    )
    await rule(
      [],
      [{ ...url('https://example.test/a.png'), data: PNG_DATA }],
      'a part holds exactly one of data and url, not both',
    )
    await rule(
      [],
      [{ type: 'file', mediaType: 'application/pdf' }],
      'a part holds exactly one of data and url, not neither',
    )
    await rule(
      [{ ...file('application/pdf'), filename: 'report.pdf' }],
      [{ ...file('application/pdf'), filename: '' }],
      'filename must not be empty',
    )
    const empty = await attempt(undefined)
    expect(empty.error).toBeInstanceOf(LugosConfigError)
    expect(String(empty.error)).toContain('run input: a list of parts must not be empty')
    expect(empty.calls).toBe(0)
    expect(empty.events).toBeUndefined()
  })

  it('FR-MED18: given maxInputTokens 5,000, one inline 1 MB PNG and the default mediaTokens, then the same with mediaTokens 6,000, when agent.run runs two steps, then the first makes both model calls, its bound counting the image as mediaTokens plus its text bytes each step, and the second stops with budget before the first model call', async () => {
    expect(MEDIA_TOKENS).toBe(2000)
    // 1,048,578 bytes once decoded; lugos never decodes them.
    const data = 'AAAA'.repeat(349_526)
    const input: RunInput = [
      { type: 'text', text: 'What is this?' },
      { type: 'image', mediaType: 'image/png', data },
    ]
    const look: Tool = {
      name: 'look',
      description: 'Looks.',
      inputSchema: { type: 'object' },
      effect: 'read',
      execute: () => 'seen',
    }
    const run = async (budget: { maxInputTokens: number; mediaTokens?: number }) => {
      const model = scriptedModel([toolTurn([['c1', 'look', '{}']]), textTurn(['A chart.'])])
      const agent = defineAgent({
        name: 'a',
        model,
        tools: [look],
        budget: { maxSteps: 2, ...budget },
        clock: fixedClock(),
        ids: sequentialIds(),
      })
      const events: AgentEvent[] = []
      for await (const event of agent.run(input)) events.push(event)
      return { requests: model.requests, last: events.at(-1) }
    }

    const allowed = await run({ maxInputTokens: 5000 })
    expect(allowed.requests).toHaveLength(2)
    expect(allowed.last).toEqual({ type: 'run.finished', stopReason: 'end', output: 'A chart.' })
    // The bound: the request's JSON bytes with the payload left out, plus MEDIA_TOKENS per media part.
    const bound = ({ signal: _, maxOutputTokens: __, ...request }: ModelRequest) => {
      const withoutData = request.messages.map((message) =>
        message.role === 'user'
          ? {
              ...message,
              content: message.content.map((part) =>
                part.type === 'image' ? { type: 'image', mediaType: 'image/png' } : part,
              ),
            }
          : message,
      )
      return (
        new TextEncoder().encode(JSON.stringify({ ...request, messages: withoutData })).length +
        MEDIA_TOKENS
      )
    }
    for (const request of allowed.requests) {
      const { signal: _, ...sent } = request
      expect(requestByteLength(sent)).toBe(bound(request))
      expect(requestByteLength(sent, { mediaTokens: 10 })).toBe(bound(request) - MEDIA_TOKENS + 10)
    }
    // The core's count each step is that bound: exactly the tokens left passes, one fewer stops.
    const [first, second] = allowed.requests.map(bound)
    const exact = 10 + (second ?? 0)
    expect((await run({ maxInputTokens: exact })).requests).toHaveLength(2)
    const short = await run({ maxInputTokens: exact - 1 })
    expect(short.requests).toHaveLength(1)
    expect(short.last).toEqual({ type: 'run.finished', stopReason: 'budget' })
    expect(first).toBeLessThan(5000)

    const refused = await run({ maxInputTokens: 5000, mediaTokens: 6000 })
    expect(refused.requests).toHaveLength(0)
    expect(refused.last).toEqual({ type: 'run.finished', stopReason: 'budget' })
  })

  it('FR-MED18: given maxInputTokens 5,000, mediaTokens 300 and a tool returning tool content with an inline 1 MB PNG, when agent.run runs two steps, then the second model call is made, the core counting the image as mediaTokens, not its base64 bytes, so its bound is requestByteLength(request, { mediaTokens: 300 }): exactly the tokens left passes, one fewer stops', async () => {
    // 1,048,578 bytes once decoded, 1,398,104 in base64: far above the budget.
    const data = 'AAAA'.repeat(349_526)
    const chart: Tool = {
      name: 'chart',
      description: 'Draws a chart.',
      inputSchema: { type: 'object' },
      effect: 'read',
      execute: () => toolContent([{ type: 'image', mediaType: 'image/png', data }], { bars: 3 }),
    }
    const run = async (maxInputTokens: number) => {
      const model = scriptedModel([toolTurn([['c1', 'chart', '{}']]), textTurn(['Three bars.'])])
      const agent = defineAgent({
        name: 'a',
        model,
        tools: [chart],
        budget: { maxSteps: 2, maxInputTokens, mediaTokens: 300 },
        clock: fixedClock(),
        ids: sequentialIds(),
      })
      const events: AgentEvent[] = []
      for await (const event of agent.run('Draw it.')) events.push(event)
      return { requests: model.requests, last: events.at(-1) }
    }

    const allowed = await run(5000)
    expect(allowed.requests).toHaveLength(2)
    expect(allowed.last).toEqual({ type: 'run.finished', stopReason: 'end', output: 'Three bars.' })
    const { signal: _, ...second } = allowed.requests[1] as ModelRequest
    expect(JSON.stringify(second.messages)).toContain(data)
    const bound = requestByteLength(second, { mediaTokens: 300 })
    expect(bound).toBeLessThan(5000 - 10)
    // The first model call reported 10 input tokens; the second's bound is the core's count.
    expect((await run(10 + bound)).requests).toHaveLength(2)
    const short = await run(10 + bound - 1)
    expect(short.requests).toHaveLength(1)
    expect(short.last).toEqual({ type: 'run.finished', stopReason: 'budget' })
  })
})
