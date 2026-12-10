// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-MED13 (plan.md, M20; ADR 0025 §5 and §7), the judge and passages: a judge sees a text
// rendering of a case input with media parts, never bytes or a URL; tool content yields no
// passages, which are read from `value` results only.
import type { AgentEvent, ContentPart, ModelStreamPart } from '@lugos/core'
import { fakeModel, fixedClock, sequentialIds } from '@lugos/testing'
import { denyNetwork } from '@lugos/testing/deny-network'
import { afterAll, describe, expect, it } from 'vitest'
import {
  citationsInContext,
  judgeScorer,
  noForbiddenSource,
  pairwiseJudge,
  pairwiseScorer,
  type RunCase,
} from '../../src/index.ts'

const network = denyNetwork()
afterAll(() => network.restore())

const PNG_DATA =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='
const PDF_DATA = 'JVBERi0xLjQK'
const URL_PART = 'https://files.example.test/scan.png?sig=SIGNED'
const INPUT: readonly ContentPart[] = [
  { type: 'text', text: 'Is this invoice paid?' },
  { type: 'image', mediaType: 'image/png', data: PNG_DATA },
  { type: 'file', mediaType: 'application/pdf', filename: 'report.pdf', data: PDF_DATA },
  { type: 'image', mediaType: 'image/jpeg', url: URL_PART },
]
const testCase: RunCase = {
  id: 'invoice',
  input: INPUT,
  expected: { output: 'Paid on 3 May.' },
}
const reply = (value: unknown): ModelStreamPart[] => [
  { type: 'text-delta', delta: JSON.stringify(value) },
  { type: 'finish', finishReason: { unified: 'stop' } },
]
const run = (output: unknown, more: readonly AgentEvent[] = []) => ({
  case: testCase,
  events: [
    { type: 'run.started', runId: 'run-1', agent: 'billing' },
    ...more,
    { type: 'run.finished', stopReason: 'end', output },
  ] satisfies AgentEvent[],
  result: { stopReason: 'end' as const, output, usage: { inputTokens: 0, outputTokens: 0 } },
})
const fixed = { budget: { maxSteps: 2 }, clock: fixedClock(0), ids: sequentialIds('judge') }
/** The text of every user message a judge's model received. */
const userText = (requests: readonly { readonly messages: readonly unknown[] }[]) =>
  JSON.stringify(requests.map((request) => request.messages.slice(1)))

describe('judges and passages with media', () => {
  it('FR-MED13: given a case whose input holds an image, a PDF and an image URL, judged by judgeScorer and pairwiseJudge, and a run whose retrieval tool returns citations as tool content, when they are scored, then each judge model sees [image image/png] and [file application/pdf report.pdf] and no base64 or URL, and the content result yields no passages', async () => {
    const model = fakeModel([reply({ reasoning: 'Same date.', score: 1 })])
    const judge = judgeScorer({
      name: 'judge',
      model,
      rubric: 'Grade the payment date.',
      scale: { kind: 'score' },
      ...fixed,
    })
    expect(await judge.score(run('Paid on 3 May.'))).toMatchObject({ score: 1 })
    const pairModel = fakeModel([
      reply({ reasoning: 'A.', verdict: 'tie' }),
      reply({ reasoning: 'B.', verdict: 'tie' }),
    ])
    const pairwise = pairwiseScorer(
      pairwiseJudge({ name: 'pair', model: pairModel, rubric: 'Prefer the exact date.', ...fixed }),
      () => 'Paid.',
    )
    expect(await pairwise.score(run('Paid on 3 May.'))).toMatchObject({ label: 'tie' })

    for (const seen of [userText(model.requests), userText(pairModel.requests)]) {
      expect(seen).toContain('Is this invoice paid?')
      expect(seen).toContain('[image image/png]')
      expect(seen).toContain('[file application/pdf report.pdf]')
      expect(seen).toContain('[image image/jpeg]')
      for (const forbidden of [PNG_DATA, PDF_DATA, URL_PART, 'files.example.test']) {
        expect(seen).not.toContain(forbidden)
      }
    }

    const passage = {
      id: 'inv#0',
      documentId: 'inv',
      content: 'Paid on 3 May.',
      similarity: 0.9,
      source: {},
    }
    const retrieved: AgentEvent = {
      type: 'tool.result',
      result: {
        callId: 'c1',
        name: 'search',
        kind: 'content',
        output: { abstain: false, passages: [passage] },
        content: [{ type: 'image', mediaType: 'image/png', data: PNG_DATA }],
      },
    }
    const cited = () => ['inv#0']
    const scored = run('Paid on 3 May. [inv#0]', [retrieved])
    expect(await citationsInContext({ cited }).score(scored)).toMatchObject({ score: 0 })
    expect(await noForbiddenSource({ forbidden: ['inv#0'] }).score(scored)).toMatchObject({
      score: 1,
    })
  })
})
