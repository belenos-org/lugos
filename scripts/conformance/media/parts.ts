// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// `media/parts.json` (ADR 0026 §3; FR-PMD3): the reference's verdict on each part list, as run
// input and as tool content. Each case is `where` (`run input` or `tool content`), the `parts`
// and the `verdict`: `{ accepted: true }`, or for run input `{ error: { name, code, message } }`
// as `agent.run` throws it before any event and any model call, or for tool content
// `{ error: { code, message } }`, the output of the `tool_failed` result the tool call gives. The
// cases are the allowed and refused examples of FR-MED2 to FR-MED4, after one text part as in
// `core/test/unit/media-input.test.ts`, and the URL edge cases of ADR 0026 §3, on which WHATWG
// parsing and a port's own checks could disagree.
import {
  type AgentEvent,
  type ContentPart,
  defineAgent,
  type JsonValue,
  LugosError,
  type RunInput,
  toolContent,
} from '@lugos/core'
import { fakeModel } from '@lugos/testing'
import { PDF, PNG, text } from './support.ts'

const SOURCE = 'packages/core/test/unit/media-input.test.ts'

type Verdict =
  | { readonly accepted: true }
  | { readonly error: { readonly name?: string; readonly code: string; readonly message: string } }
type Case = {
  readonly name: string
  readonly where: 'run input' | 'tool content'
  readonly parts: readonly unknown[]
}

const LOOK = text('Look:')
const image = (mediaType: string, more: object = { data: 'iVBORw0KGgo=' }) => ({
  type: 'image',
  mediaType,
  ...more,
})
const file = (mediaType: string, more: object = { data: 'iVBORw0KGgo=' }) => ({
  type: 'file',
  mediaType,
  ...more,
})
const url = (value: string) => image('image/png', { url: value })

/** A run input case: one text part, then `part`. */
const input = (name: string, part: unknown): Case => ({
  name,
  where: 'run input',
  parts: [LOOK, part],
})

const CASES: readonly Case[] = [
  ...['image/png', 'image/jpeg', 'image/gif', 'image/webp'].map((type) =>
    input(`an image ${type}`, image(type)),
  ),
  input('a file application/pdf', file('application/pdf')),
  ...['image/svg+xml', 'image/bmp', 'application/pdf', ''].map((type) =>
    input(`an image ${type || 'with an empty media type'}`, image(type)),
  ),
  ...['image/png', 'text/plain', ''].map((type) =>
    input(`a file ${type || 'with an empty media type'}`, file(type)),
  ),
  input('a part of type audio', { type: 'audio', mediaType: 'audio/wav', data: 'iVBORw0KGgo=' }),
  input('a text part whose text is a number', { type: 'text', text: 1 }),
  ...[
    ['data iVBORw0KGgo=', 'iVBORw0KGgo='],
    ['data AAAA', 'AAAA'],
    ['the test PNG', PNG.data],
    ['empty data', ''],
    ['a newline inside the data', 'iVBO\nRw0KGgo='],
    ['a data: prefix', `data:image/png;base64,${PNG.data}`],
    ['the URL-safe alphabet', 'ab-_'],
    ['data without padding', 'AAA'],
    ['data with one padding too many', 'AA==='],
    ['data with a space', 'AAAA AAAA'],
  ].map(([name = '', data]) => input(name, image('image/png', { data }))),
  input('data that is not a string', image('image/png', { data: 1 })),
  ...[
    'https://example.test/a.png?sig=x',
    'http://example.test/a.png',
    'data:image/png;base64,AAAA',
    'file:///a.png',
    '/a.png',
    'https://u:p@example.test/a.png',
    'https://u@example.test/a.png',
    // ADR 0026 §3: an upper-case scheme, no slashes, an IPv6 host, an explicit port, a
    // percent-encoded userinfo, an empty host, a space in the host, a fragment.
    'HTTPS://example.test/a.png',
    'https:example.test/a.png',
    'https://[::1]/a.png',
    'https://example.test:8443/a.png',
    'https://%75@example.test/a.png',
    'https://',
    'https:///a.png',
    'https://exa mple.test/a.png',
    'https://example.test/a.png#part',
    // M21 T16 (F1): the hosts WHATWG reads further. An IPv4 address, in the shorthand forms too;
    // an IPv6 address, compressed or ending in an IPv4 address; a Punycode label with nothing
    // after `xn--`; a percent-encoded host; a tab or a newline inside the host, which is removed.
    'https://1.2.3.256/a.png',
    'https://1.2.3/a.png',
    'https://1.2.3.4./a.png',
    'https://1.2.3.4.5/a.png',
    'https://1.2.3.08/a.png',
    'https://0x1.0x2.3.4/a.png',
    'https://4294967295/a.png',
    'https://4294967296/a.png',
    'https://example.1/a.png',
    'https://[1::2::3]/a.png',
    'https://[1:2:3:4:5:6:7:8]/a.png',
    'https://[1:2:3:4:5:6:7]/a.png',
    'https://[1::2:3:4:5:6:7:8]/a.png',
    'https://[::ffff:1.2.3.4]/a.png',
    'https://[::1.2.3.256]/a.png',
    'https://[12345::1]/a.png',
    'https://[::1%25eth0]/a.png',
    'https://xn--/a.png',
    'https://a.XN--/a.png',
    'https://xn--nxasmq6b.test/a.png',
    'https://ex%61mple.test/a.png',
    'https://%31.2.3.4/a.png',
    'https://ex%20ample.test/a.png',
    'https://ex%FFample.test/a.png',
    'https://exa\tmple.test/a.png',
    'https://exa\nmple.test/a.png',
    // M21 T16 (N1): an IPv4 part too large for 64 bits, in hexadecimal, decimal and octal.
    'https://0x10000000000000000/a.png',
    'https://1.0x10000000000000000/a.png',
    'https://99999999999999999999/a.png',
    'https://1.2.3.099999999999999999999/a.png',
    'https://0777777777777777777777777/a.png',
  ].map((value) => input(`url ${value}`, url(value))),
  input('a url that is not a string', image('image/png', { url: 1 })),
  input(
    'both data and url',
    image('image/png', { data: 'AAAA', url: 'https://example.test/a.png' }),
  ),
  input('neither data nor url', file('application/pdf', {})),
  input(
    'a file with a filename',
    file('application/pdf', { data: 'AAAA', filename: 'report.pdf' }),
  ),
  input('an empty filename', file('application/pdf', { data: 'AAAA', filename: '' })),
  input('a file pdf by url', file('application/pdf', { url: 'https://example.test/r.pdf' })),
  { name: 'an empty list', where: 'run input', parts: [] },
  {
    name: 'every form',
    where: 'run input',
    parts: [LOOK, PNG, url('https://example.test/a.webp'), PDF],
  },
  { name: 'tool content: an image', where: 'tool content', parts: [PNG] },
  {
    name: 'tool content: text, an image and a PDF',
    where: 'tool content',
    parts: [text('Chart:'), PNG, PDF],
  },
  { name: 'tool content: an empty list', where: 'tool content', parts: [] },
  {
    name: 'tool content: a url',
    where: 'tool content',
    parts: [text('Chart:'), url('https://example.test/a.png')],
  },
  { name: 'tool content: an image/bmp', where: 'tool content', parts: [image('image/bmp')] },
  {
    name: 'tool content: data without padding',
    where: 'tool content',
    parts: [PNG, image('image/png', { data: 'AAA' })],
  },
  {
    name: 'tool content: neither data nor url',
    where: 'tool content',
    parts: [file('application/pdf', {})],
  },
]

const finish = { type: 'finish', finishReason: { unified: 'stop' } } as const

/** The reference's verdict on `parts` as run input: no event and no model call when refused. */
async function asInput(name: string, parts: readonly unknown[]): Promise<Verdict> {
  const model = fakeModel([[{ type: 'text-delta', delta: 'ok' }, finish]])
  const agent = defineAgent({ name: 'a', model, budget: { maxSteps: 1 } })
  const events: AgentEvent[] = []
  try {
    // Untyped parts on purpose: the cases hold what the types refuse.
    const given: RunInput = JSON.parse(JSON.stringify(parts))
    const run = agent.run(given)
    for await (const event of run) events.push(event)
  } catch (error) {
    if (!(error instanceof LugosError) || events.length > 0 || model.requests.length > 0) {
      throw new Error(`parts ${name}: refused after an event or a model call, or not by lugos`)
    }
    return { error: { name: error.name, code: error.code, message: error.message } }
  }
  if (events.at(-1)?.type !== 'run.finished' || model.requests.length !== 1) {
    throw new Error(`parts ${name}: the accepted input did not run to its end`)
  }
  return { accepted: true }
}

/** The reference's verdict on `parts` as the tool content a tool returns. */
async function asToolContent(name: string, parts: readonly unknown[]): Promise<Verdict> {
  const model = fakeModel([
    [
      { type: 'tool-call', callId: 'c1', name: 'snap', input: '{}' },
      { type: 'finish', finishReason: { unified: 'tool-calls' } },
    ],
    [{ type: 'text-delta', delta: 'ok' }, finish],
  ])
  const content: readonly ContentPart[] = JSON.parse(JSON.stringify(parts))
  const snap = {
    name: 'snap',
    description: 'Snaps.',
    inputSchema: { type: 'object' },
    effect: 'read' as const,
    execute: () => toolContent(content, { ok: true }),
  }
  const agent = defineAgent({ name: 'a', model, tools: [snap], budget: { maxSteps: 2 } })
  const events: AgentEvent[] = []
  for await (const event of agent.run('Snap it.')) events.push(event)
  const result = events.find((event) => event.type === 'tool.result')
  if (result?.type !== 'tool.result') throw new Error(`parts ${name}: no tool result`)
  if (result.result.kind === 'content') return { accepted: true }
  const output: JsonValue | undefined = result.result.output
  const code = Reflect.get(Object(output), 'code')
  const message = Reflect.get(Object(output), 'message')
  if (result.result.kind !== 'error' || typeof code !== 'string' || typeof message !== 'string') {
    throw new Error(`parts ${name}: tool content gave a ${result.result.kind} result`)
  }
  return { error: { code, message } }
}

/** The fixture file. */
export async function partsFile(pin: string) {
  const cases = []
  for (const { name, where, parts } of CASES) {
    const verdict =
      where === 'run input' ? await asInput(name, parts) : await asToolContent(name, parts)
    cases.push({ name, where, parts, verdict })
  }
  return { fixture: 'media-parts', version: 1, pin, source: SOURCE, cases }
}
