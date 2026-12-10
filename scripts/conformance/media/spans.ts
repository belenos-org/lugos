// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// `media/spans.json` (ADR 0025 §7, ADR 0026 §5; FR-PMD9): the spans `tracedAgent` records for a
// run with media, through the recording tracer of the wave-2 otel fixtures (`wave2/otel.ts`:
// `id`, `parent`, `name`, `kind`, `start`, `end`, `attributes`, `status` per span, in start
// order). Each case gives the `run` (`support.ts`) and the `trace` options: the tracer's
// `clock`, `content`, and a `redact` that replaces `find` with `replace` in each text it is given.
// `redacted` lists each text and place `redact` received, in order. `forbidden` lists what no
// attribute and no text given to `redact` may hold: the payloads, the URL and its parts.

import { tracedAgent } from '@lugos/otel'
import { fixedClock } from '@lugos/testing'
import { canonicalize } from '../canonical.ts'
import { recordingTracer } from '../wave2/otel.ts'
import { agentOf, type MediaRun, PNG, stubTool, textReply, toolReply } from './support.ts'

const SOURCE = 'packages/otel/test/acceptance/media.test.ts'
const PDF_DATA = 'JVBERi0xLjQK'
const SIGNED = 'https://images.example.test/cat.webp?sig=SIGNED-SECRET'
const FORBIDDEN = [PNG.data, PDF_DATA, SIGNED, 'images.example.test', 'SIGNED-SECRET']

const RUN: MediaRun = {
  agent: {
    name: 'reader',
    instructions: 'Compare the documents.',
    budget: { maxSteps: 2 },
    tools: [stubTool('snapshot', { 'call-1': { content: [PNG], output: { page: 1 } } })],
    clock: { start: 0, step: 1 },
  },
  model: {
    id: 'prov:mod',
    turns: [toolReply('call-1', 'snapshot', { page: 1 }), textReply('Both match.')],
  },
  ids: { prefix: 'lugos-' },
  input: [
    { type: 'text', text: 'Compare ana@example.org with these.' },
    PNG,
    { type: 'image', mediaType: 'image/webp', url: SIGNED },
    { type: 'file', mediaType: 'application/pdf', filename: 'report.pdf', data: PDF_DATA },
  ],
}
const REDACT = { find: 'ana@example.org', replace: '[email]' } as const

/** The fixture file. */
export async function spansFile(pin: string) {
  const cases = []
  for (const content of ['span', 'none'] as const) {
    const trace = { clock: { start: 1_000, step: 10 }, content, redact: REDACT }
    const { tracer, spans } = recordingTracer()
    const redacted: [string, string][] = []
    const agent = tracedAgent(agentOf(RUN), {
      tracer,
      clock: fixedClock(trace.clock.start, trace.clock.step),
      content,
      redact: (text, where) => {
        redacted.push([text, where])
        return text.replaceAll(REDACT.find, REDACT.replace)
      },
    })
    const result = await agent.run(RUN.input).result
    if (result.stopReason !== 'end') throw new Error(`spans ${content}: ${result.stopReason}`)
    const recorded = JSON.parse(canonicalize(spans))
    const text = JSON.stringify([recorded, redacted])
    for (const forbidden of FORBIDDEN) {
      if (text.includes(forbidden)) throw new Error(`spans ${content}: ${forbidden} recorded`)
    }
    cases.push({ name: `content ${content}`, run: RUN, trace, spans: recorded, redacted })
  }
  return { fixture: 'media-spans', version: 1, pin, source: SOURCE, forbidden: FORBIDDEN, cases }
}
