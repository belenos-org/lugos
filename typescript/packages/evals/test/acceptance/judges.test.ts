// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Judge scorers and agreement (ADR 0014, sections 5 and 7): FR-EVL7 to FR-EVL10, through the
// package's entry point. Judges run on scripted models, with a fixed clock and sequential ids.
import type { AgentEvent, ModelStreamPart } from '@lugos/core'
import { LugosConfigError } from '@lugos/core'
import { fakeModel, fixedClock, sequentialIds } from '@lugos/testing'
import { denyNetwork } from '@lugos/testing/deny-network'
import { afterAll, describe, expect, it } from 'vitest'
import {
  agreement,
  judgeScorer,
  pairwiseJudge,
  pairwiseScorer,
  type RunCase,
  runGoldenSet,
} from '../../src/index.ts'

const network = denyNetwork()
afterAll(() => network.restore())

const usage = { inputTokens: 50, outputTokens: 20 }
const reply = (text: string): ModelStreamPart[] => [
  { type: 'text-delta', delta: text },
  { type: 'finish', finishReason: { unified: 'stop' }, usage },
]
const json = (value: unknown) => reply(JSON.stringify(value))

const RUBRIC = 'Grade whether the answer gives the refund delay stated in the expected answer.'
const testCase = {
  id: 'refund-delay',
  input: 'When are refunds paid?',
  expected: { output: 'Within 14 days of the return.' },
} satisfies RunCase
const actual = 'Refunds arrive within 14 days.'

function events(output: unknown): AgentEvent[] {
  return [
    { type: 'run.started', runId: 'run-1', agent: 'help-desk' },
    { type: 'run.finished', stopReason: 'end', output },
  ]
}

const judged = (output: unknown = actual) => ({
  case: testCase,
  events: events(output),
  result: { stopReason: 'end' as const, output, usage: { inputTokens: 0, outputTokens: 0 } },
})

const fixed = { budget: { maxSteps: 2 }, clock: fixedClock(0), ids: sequentialIds('judge') }

describe('FR-EVL7', () => {
  it('FR-EVL7: given judgeScorer on a model that replies in the schema, with a score then with a label, when a case is scored, then the score is the reply score or the label mapped score with explanation, label and usage, the rubric is the only system text, the judged material is only in the user message and toolChoice is none', async () => {
    const scoring = fakeModel([json({ reasoning: 'Same delay.', score: 0.75 })])
    const labelling = fakeModel([json({ reasoning: 'Same delay.', label: 'correct' })])

    const byScore = judgeScorer({
      name: 'judge',
      model: scoring,
      rubric: RUBRIC,
      scale: { kind: 'score' },
      ...fixed,
    })
    const byLabel = judgeScorer({
      name: 'judge',
      model: labelling,
      rubric: RUBRIC,
      scale: { kind: 'labels', labels: { correct: 1, partial: 0.5, wrong: 0 } },
      ...fixed,
    })

    expect(await byScore.score(judged())).toStrictEqual({
      score: 0.75,
      explanation: 'Same delay.',
      usage,
    })
    expect(await byLabel.score(judged())).toStrictEqual({
      score: 1,
      explanation: 'Same delay.',
      label: 'correct',
      usage,
    })
    for (const model of [scoring, labelling]) {
      const [request] = model.requests
      if (request === undefined) throw new Error('the judge sent no request')
      expect(request.toolChoice).toBe('none')
      expect(request.tools).toEqual([])
      const system = request.messages.filter((message) => message.role === 'system')
      expect(system).toEqual([{ role: 'system', content: RUBRIC }])
      const others = request.messages.filter((message) => message.role !== 'user')
      const users = request.messages.filter((message) => message.role === 'user')
      for (const material of [testCase.input, actual, 'Within 14 days of the return.']) {
        expect(JSON.stringify(others)).not.toContain(material)
        expect(JSON.stringify(users)).toContain(JSON.stringify(material).slice(1, -1))
      }
    }
  })
})

describe('FR-EVL8', () => {
  it('FR-EVL8: given a judge reply that is not JSON, one outside the schema, a judge run ending on its budget, a model error and a reply with a tool call, when a case is scored, then it is not scored with output_invalid for the first two and judge_failed for the others, never 0, and the report does not reject', async () => {
    const toolCall: ModelStreamPart[] = [
      { type: 'tool-call', callId: 'c1', name: 'search', input: '{}' },
      { type: 'finish', finishReason: { unified: 'tool-calls' }, usage },
    ]
    const scripts: readonly (readonly ModelStreamPart[][])[] = [
      [reply('It looks right.')],
      [json({ reasoning: 'Fine.', score: 2 })],
      [json({ reasoning: 'Fine.', score: 0.5 })],
      [[{ type: 'error', error: new Error('upstream down'), requestSent: true }]],
      [toolCall, toolCall],
    ]
    const results = []
    for (const [index, script] of scripts.entries()) {
      const scorer = judgeScorer({
        name: 'judge',
        model: fakeModel(script),
        rubric: RUBRIC,
        scale: { kind: 'score' },
        ...fixed,
        // The third judge has a budget too small for its single model call.
        budget: index === 2 ? { maxSteps: 2, maxInputTokens: 1 } : { maxSteps: 2 },
      })
      const report = await runGoldenSet({
        cases: [testCase],
        run: () => events(actual),
        scorers: [scorer],
      })
      results.push(report.results[0]?.scores.judge)
    }

    expect(results.map((result) => result && 'code' in result && result.code)).toEqual([
      'output_invalid',
      'output_invalid',
      'judge_failed',
      'judge_failed',
      'judge_failed',
    ])
    for (const result of results) expect(result).not.toHaveProperty('score')
  })
})

describe('FR-EVL9', () => {
  it('FR-EVL9: given pairwise replies that agree across both orders, that disagree, and where one order is invalid, when compare runs, then agreement gives the verdict, disagreement a tie and an invalid order not scored, raw holds both verdicts mapped back, and pairwiseScorer scores candidate 1, tie 0.5 and baseline 0', async () => {
    const verdict = (value: 'first' | 'second' | 'tie') =>
      json({ reasoning: 'Compared.', verdict: value })
    const judge = (script: readonly ModelStreamPart[][]) => {
      const model = fakeModel(script)
      return {
        model,
        compare: pairwiseJudge({ name: 'pairwise', model, rubric: RUBRIC, ...fixed }),
      }
    }
    const pair = { input: testCase.input, baseline: 'In two weeks.', candidate: actual }

    // The second run shows the candidate first, so its "first" means the candidate.
    const agreeing = judge([verdict('second'), verdict('first')])
    const disagreeing = judge([verdict('first'), verdict('first')])
    const invalid = judge([verdict('second'), reply('not json')])

    expect(await agreeing.compare(pair)).toStrictEqual({
      verdict: 'candidate',
      raw: ['candidate', 'candidate'],
    })
    expect(await disagreeing.compare(pair)).toStrictEqual({
      verdict: 'tie',
      raw: ['baseline', 'candidate'],
    })
    expect(await invalid.compare(pair)).toMatchObject({ code: 'output_invalid' })
    const [first, second] = agreeing.model.requests.map((request) =>
      JSON.stringify(request.messages.filter((message) => message.role === 'user')),
    )
    expect(first?.indexOf('In two weeks.')).toBeLessThan(first?.indexOf('14 days') ?? -1)
    expect(second?.indexOf('14 days')).toBeLessThan(second?.indexOf('In two weeks.') ?? -1)

    const scoreOf = async (script: readonly ModelStreamPart[][]) =>
      pairwiseScorer(judge(script).compare, () => 'In two weeks.').score(judged())
    expect(await scoreOf([verdict('second'), verdict('first')])).toMatchObject({ score: 1 })
    expect(await scoreOf([verdict('tie'), verdict('tie')])).toMatchObject({ score: 0.5 })
    expect(await scoreOf([verdict('first'), verdict('second')])).toMatchObject({ score: 0 })
    expect(await pairwiseScorer(judge([]).compare, () => undefined).score(judged())).toMatchObject({
      code: 'not_applicable',
    })
  })
})

describe('FR-EVL10', () => {
  it('FR-EVL10: given label pairs forming the 2x2 table of ADR 0014, then pairs with p_e = 1, then a duplicate id, when agreement runs, then percent agreement and kappa equal 0.7 and 0.4, kappa is null when p_e = 1, and a duplicate id throws', () => {
    const cells = [
      ['yes', 'yes', 20],
      ['yes', 'no', 5],
      ['no', 'yes', 10],
      ['no', 'no', 15],
    ] as const
    const pairs = cells.flatMap(([judge, human, count]) =>
      Array.from({ length: count }, (_, index) => ({
        id: `${judge}-${human}-${index}`,
        judge,
        human,
      })),
    )

    const result = agreement(pairs)

    expect(result.agreement).toBeCloseTo(0.7, 12)
    expect(result.kappa).toBeCloseTo(0.4, 12)
    expect(
      agreement([
        { id: 'a', judge: 'yes', human: 'yes' },
        { id: 'b', judge: 'yes', human: 'yes' },
      ]),
    ).toStrictEqual({ agreement: 1, kappa: null })
    expect(() =>
      agreement([
        { id: 'a', judge: 'yes', human: 'yes' },
        { id: 'a', judge: 'no', human: 'yes' },
      ]),
    ).toThrow(LugosConfigError)
    // A label scored outside [0, 1] is refused before any model call (judge finding 4).
    expect(() =>
      judgeScorer({
        name: 'judge',
        model: fakeModel([]),
        rubric: RUBRIC,
        budget: { maxSteps: 1 },
        scale: { kind: 'labels', labels: { good: 2, bad: 0 } },
      }),
    ).toThrow(LugosConfigError)
  })
})

const isRecord = (value: unknown): value is { readonly [key: string]: unknown } =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** The subset of JSON Schema the judge sends: enough to read which fixtures it accepts. */
function schemaAccepts(schema: unknown, value: unknown): boolean {
  if (!isRecord(schema)) return false
  const { type, minimum, maximum, properties, required } = schema
  if (Array.isArray(schema.enum) && !schema.enum.includes(value)) return false
  if (type === 'string') return typeof value === 'string'
  if (type === 'number') {
    if (typeof value !== 'number') return false
    return (
      (typeof minimum !== 'number' || value >= minimum) &&
      (typeof maximum !== 'number' || value <= maximum)
    )
  }
  if (type !== 'object' || !isRecord(value) || !isRecord(properties) || !Array.isArray(required)) {
    return false
  }
  return (
    required.every((key) => typeof key === 'string' && key in value) &&
    Object.entries(value).every(([key, field]) =>
      key in properties
        ? schemaAccepts(properties[key], field)
        : schema.additionalProperties !== false,
    )
  )
}

describe('judge schema', () => {
  it('given fixture replies, when the JSON Schema sent to the model and the judge validator read them, then both accept exactly the same ones', async () => {
    const fixtures: readonly unknown[] = [
      { reasoning: 'Fine.', score: 0.5 },
      { reasoning: 'Fine.', score: 0 },
      { reasoning: 'Fine.', score: 1 },
      { reasoning: 'Fine.', score: 1.5 },
      { reasoning: 'Fine.', score: -0.1 },
      { reasoning: 'Fine.', score: '0.5' },
      { reasoning: 3, score: 0.5 },
      { score: 0.5 },
      { reasoning: 'Fine.' },
      { reasoning: 'Fine.', score: 0.5, extra: true },
      { reasoning: 'Fine.', label: 'correct' },
      [],
      'Fine.',
      null,
    ]
    for (const fixture of fixtures) {
      const model = fakeModel([json(fixture)])
      const scorer = judgeScorer({
        name: 'judge',
        model,
        rubric: RUBRIC,
        scale: { kind: 'score' },
        ...fixed,
      })
      const result = await scorer.score(judged())
      const format = model.requests[0]?.responseFormat
      if (format?.type !== 'json') throw new Error('the judge asked for no JSON answer')

      expect('score' in result, JSON.stringify(fixture)).toBe(schemaAccepts(format.schema, fixture))
    }
  })
})
