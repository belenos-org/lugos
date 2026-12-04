// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The evals fixtures (ADR 0018, section 13; FR-LANG30), one folder per golden set:
// `dataset.jsonl` is what `formatCases` writes for its cases, which `readCases` reads back;
// `setup.json` gives, in canonical text, the golden set's options (`trials`, `passAt`, `runIds`),
// its scorers as data (the built-in heuristics and `trajectoryMatch` with their options), and one
// run per case and trial, keyed `<case id>/<trial>` (`agents.ts`); `report.json` holds the
// `GoldenSetReport` of `runGoldenSet` in canonical text, and `report.md` is `formatReport` of it,
// byte for byte.
import {
  type EvalCase,
  exactMatch,
  formatCases,
  formatReport,
  includes,
  jsonMatch,
  readCases,
  regexMatch,
  runGoldenSet,
  type Scorer,
  type TrajectoryOptions,
  trajectoryMatch,
} from '@lugos/evals'
import { canonicalize } from '../canonical.ts'
import { agentOf, type RunSetup, textReply, toolReply } from './agents.ts'

/** A scorer as data. */
export type ScorerSetup =
  | { readonly scorer: 'exactMatch' | 'includes' | 'regexMatch' }
  | { readonly scorer: 'jsonMatch'; readonly ignore?: readonly string[] }
  | ({ readonly scorer: 'trajectoryMatch' } & Omit<TrajectoryOptions, 'tools'>)

type GoldenSetCase = {
  readonly source: string
  readonly title: string
  readonly cases: readonly EvalCase[]
  readonly scorers: readonly ScorerSetup[]
  readonly trials?: number
  readonly passAt?: number
  readonly runs: (caseId: string, trial: number) => RunSetup
}

function scorerOf(setup: ScorerSetup): Scorer {
  switch (setup.scorer) {
    case 'exactMatch':
      return exactMatch()
    case 'includes':
      return includes()
    case 'regexMatch':
      return regexMatch()
    case 'jsonMatch':
      return jsonMatch(setup.ignore ? { ignore: setup.ignore } : {})
    case 'trajectoryMatch': {
      const { scorer: _, ...options } = setup
      return trajectoryMatch(options)
    }
  }
}

const lookup = (calls: RunSetup['tools'][number]['calls']): RunSetup['tools'][number] => ({
  name: 'lookup',
  description: 'Looks a city up.',
  inputSchema: { type: 'object', properties: { city: { type: 'string' } } },
  effect: 'read',
  calls,
})

/** A run answering `text`, after a `lookup` call when `city` is given. */
function answer(prefix: string, text: string, city?: string): RunSetup {
  return {
    agent: { name: 'guide', budget: { maxSteps: 3 } },
    model: {
      id: 'test:scripted',
      turns: city ? [toolReply('call-1', 'lookup', { city }), textReply(text)] : [textReply(text)],
    },
    tools: city ? [lookup({ 'call-1': { value: { city, country: 'France' } } })] : [],
    clock: { start: 0, step: 1 },
    ids: { prefix },
    input: 'Answer the question.',
  }
}

const SETS: Readonly<Record<string, GoldenSetCase>> = {
  'golden-set': {
    source: 'packages/evals/test/usage/run-a-golden-set-and-read-its-report.test.ts',
    title:
      'given three cases, two of them with an expected answer, when runGoldenSet runs them through the agent, then the report gives each scorer its mean over scored cases only, counts the not-scored case apart and keeps one row per case in case order',
    cases: [
      {
        id: 'capital',
        expected: { output: 'Paris', trajectory: [{ name: 'lookup', input: { city: 'Paris' } }] },
      },
      { id: 'record', expected: { output: { city: 'Lyon', country: 'France', at: 1 } } },
      { id: 'no | expected\nanswer', shouldAbstain: true },
    ],
    scorers: [
      { scorer: 'exactMatch' },
      { scorer: 'includes' },
      { scorer: 'jsonMatch', ignore: ['at'] },
      { scorer: 'regexMatch' },
      { scorer: 'trajectoryMatch', order: 'same', args: 'exact' },
    ],
    runs: (caseId) =>
      caseId === 'capital'
        ? answer('cap-', 'Paris', 'Paris')
        : caseId === 'record'
          ? answer('rec-', '{"city":"Lyon","country":"France","at":2}')
          : answer('none-', 'I do not know.'),
  },
  trials: {
    source: 'packages/evals/test/acceptance/trials.test.ts',
    title:
      'FR-EVL13: given runGoldenSet with trials 5, when it runs, then each case runs 5 times and the per-case and suite statistics equal the reference values; trials 1 passed explicitly gives a Wilson interval, more trials none, and no option no suite',
    cases: [
      { id: 'steady', expected: { output: 'yes' } },
      { id: 'flaky', expected: { output: 'yes' } },
      { id: 'wrong', expected: { output: 'yes' } },
    ],
    scorers: [{ scorer: 'exactMatch' }, { scorer: 'includes' }],
    trials: 3,
    passAt: 1,
    runs: (caseId, trial) =>
      answer(
        `${caseId}-${trial}-`,
        caseId === 'steady' ? 'yes' : caseId === 'flaky' && trial !== 1 ? 'yes' : 'no, not yes',
      ),
  },
}

/** The files of each golden set's folder, by path under `conformance/fixtures/evals/`. */
export async function evalsFixtures(): Promise<Map<string, string>> {
  const files = new Map<string, string>()
  for (const [name, set] of Object.entries(SETS)) {
    const dataset = formatCases(set.cases)
    const cases = readCases(dataset)
    const runs: Record<string, RunSetup> = {}
    for (const testCase of cases) {
      for (let trial = 0; trial < (set.trials ?? 1); trial += 1) {
        runs[`${testCase.id}/${trial}`] = set.runs(testCase.id, trial)
      }
    }
    const report = await runGoldenSet({
      cases,
      run: (testCase, trial) =>
        agentOf(runs[`${testCase.id}/${trial}`] as RunSetup).run(
          (runs[`${testCase.id}/${trial}`] as RunSetup).input,
        ),
      scorers: set.scorers.map(scorerOf),
      runIds: true,
      ...(set.trials !== undefined && { trials: set.trials }),
      ...(set.passAt !== undefined && { passAt: set.passAt }),
    })
    const setup = {
      scorers: set.scorers,
      runIds: true,
      ...(set.trials !== undefined && { trials: set.trials }),
      ...(set.passAt !== undefined && { passAt: set.passAt }),
      runs,
    }
    const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`
    files.set(
      `${name}/setup.json`,
      json({ source: set.source, title: set.title, setup: canonicalize(setup) }),
    )
    files.set(`${name}/dataset.jsonl`, dataset)
    files.set(`${name}/report.json`, json({ report: canonicalize(report) }))
    files.set(`${name}/report.md`, formatReport(report))
  }
  return files
}
