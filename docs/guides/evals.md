# Guide: measure an agent with `@lugos/evals`

This guide measures the help-centre assistant of the [rag guide](rag.md) on a golden set: does it abstain when it should, does it cite only what it retrieved, does it ever touch another workspace's documents? The result is a JSON report, a Markdown table and thresholds a CI job can enforce. The reference for every option is the [`@lugos/evals` README](../../typescript/packages/evals/README.md).

## The problem

You changed the assistant's instructions, its similarity threshold or its model. Is it better or worse? Reading a few answers by hand does not tell you, and a test that asserts one exact answer breaks at every harmless rewording. You need a fixed list of questions with expectations, scores that do not depend on luck, and a number per property that you can compare between versions and gate in CI.

`@lugos/evals` runs a **golden set**: a list of cases, a function that runs one case, and **scorers**. Each scorer reads a run's events and result and returns a score in [0, 1], or says the run is **not scored** when it cannot judge it; a run that is not scored is counted apart, never as 0. The scorers used here are deterministic: abstention, citations, forbidden sources and schema validity. The package also compares outputs and tool calls with expected ones, and grades runs with a judge model of yours; the last section closes the loop from production runs back to the golden set. Here the retrieval is real, from `@lugos/rag` over the testing embedder, and a scripted model plays each case's reply.

## A complete program

```ts runnable
import { defineAgent } from '@lugos/core'
import {
  abstainedCorrectly,
  checkThresholds,
  citationsInContext,
  formatReport,
  noForbiddenSource,
  readCases,
  runGoldenSet,
} from '@lugos/evals'
import { indexDocuments, retrievalTool, retriever } from '@lugos/rag'
import { fakeModel, hashEmbedder, memoryVectorPort } from '@lugos/testing'

// The corpus: two workspaces in one index.
const embedder = hashEmbedder({ dimensions: 128 })
const vectors = memoryVectorPort()
await indexDocuments({
  embedder,
  vectors,
  chunking: { size: 800, overlap: 100 },
  documents: [
    { documentId: 'acme-refunds', text: '# Refunds\n\nRefunds are paid within 14 days.', metadata: { workspace: 'acme' } },
    { documentId: 'globex-refunds', text: '# Refunds\n\nRefunds are paid as store credit.', metadata: { workspace: 'globex' } },
  ],
})
const search = retrievalTool(
  retriever<{ workspace: string }>({
    embedder,
    vectors,
    mandatoryFilter: ({ workspace }) => [{ workspace }],
    topK: 3,
    minSimilarity: 0.2,
  }),
)

// The golden set, versioned with the code. In an application: `await readFile('golden.jsonl', 'utf8')`.
const cases = readCases(
  [
    '{"id":"refund-delay","question":"When are refunds paid?","shouldAbstain":false}',
    '{"id":"office-cat","question":"Which colour is the office cat?","shouldAbstain":true}',
  ].join('\n'),
)

// Stands in for the model under test: one scripted final reply per case.
const replies: Record<string, string> = {
  'refund-delay': 'Within 14 days [acme-refunds#0].',
  'office-cat': 'I do not know.',
}
const questionOf = (field: unknown) => {
  if (typeof field !== 'string') throw new Error('every case needs a question')
  return field
}
const citedIds = (output: unknown) =>
  typeof output === 'string' ? [...output.matchAll(/\[([^\]]+)\]/g)].map((match) => match[1] ?? '') : []

const report = await runGoldenSet({
  cases,
  // Each case gets a fresh agent and runs in the acme workspace.
  run: (testCase) => {
    const question = questionOf(testCase.question)
    const model = fakeModel([
      [
        { type: 'tool-call', callId: 'call-1', name: 'search', input: JSON.stringify({ query: question }) },
        { type: 'finish', finishReason: { unified: 'tool-calls' }, usage: { inputTokens: 80, outputTokens: 10 } },
      ],
      [
        { type: 'text-delta', delta: replies[testCase.id] ?? '' },
        { type: 'finish', finishReason: { unified: 'stop' }, usage: { inputTokens: 140, outputTokens: 9 } },
      ],
    ])
    const agent = defineAgent<{ workspace: string }>({ name: 'help-desk', model, tools: [search], budget: { maxSteps: 4 } })
    return agent.run(question, { context: { workspace: 'acme' } })
  },
  scorers: [
    abstainedCorrectly({ abstained: ({ result }) => result.output === 'I do not know.' }),
    citationsInContext({ cited: (result) => citedIds(result.output), tool: 'search' }),
    noForbiddenSource({
      forbidden: (passage) => !passage.documentId.startsWith('acme-'),
      tool: 'search',
    }),
  ],
})

console.log(report.scorers)
// {
//   abstainedCorrectly: { mean: 1, scored: 2, notScored: 0 },
//   citationsInContext: { mean: 1, scored: 1, notScored: 1 },   (office-cat cites nothing)
//   noForbiddenSource: { mean: 1, scored: 2, notScored: 0 },
// }
console.log(formatReport(report)) // a deterministic Markdown table, for the pull request

const checks = checkThresholds(report, { abstainedCorrectly: 1, citationsInContext: 0.95, noForbiddenSource: 1 })
const failed = checks.filter((check) => !check.passed)
if (failed.length > 0) throw new Error(`below threshold: ${failed.map((check) => check.scorer).join(', ')}`)
```

## The steps

1. **The cases.** `readCases` parses JSONL text, one object per line with a string `id` and an optional boolean `shouldAbstain`; the other fields are `unknown` for you to check, as `questionOf` does. The package reads no file: you read the dataset and version it with your code.
2. **The run function.** `run(testCase)` returns any iterable of events, usually `agent.run(...)`. Cases run one after another, each with a fresh agent, so a deterministic run gives the same report every time. Run your real model here when you evaluate it; with a scripted one, the golden set is a regression test of everything around the model.
3. **The scorers.** `abstainedCorrectly` compares your own definition of abstaining with the case's `shouldAbstain`, and does not score an unlabelled case. `citationsInContext` scores the share of cited passage ids that the `search` tool actually returned in that run; a case that cites nothing is not scored. `noForbiddenSource` scores 0 when any retrieved passage is forbidden, here any passage outside the `acme` workspace. A predicate judges retrieved passages only, and refuses a `cited` accessor; to also check the ids an answer cites, give `forbidden` as a list of passage ids with a `cited` accessor. Scorers read retrieval from `tool.result` events with the shape `{ abstain, passages }`, which `@lugos/rag` produces.
4. **Your own scorers.** `defineScorer({ name, score })` adds any rule: a token limit read from `result.usage`, a format check, or a judge model of your own. A score outside [0, 1] is a programming error and rejects.
5. **The report.** `report` is JSON: per scorer, the `mean` over scored cases with the `scored` and `notScored` counts, and per case each score. Store it as an artefact to compare versions. `formatReport` renders the same report as Markdown, byte for byte the same for the same report.
6. **The gate.** `checkThresholds` returns one check per scorer, `passed` when its mean reaches the minimum. It throws nothing for a low score: failing the CI job is your script's decision, here a `throw`.

### From production runs back to the golden set

A golden set ages: users ask what nobody wrote down. Score a sample of production runs as they end, turn a good run into a regression case, measure each version over several trials, and compare the reports before shipping.

```ts runnable
import { type AgentEvent, defineAgent, type ModelStreamPart, type Tool } from '@lugos/core'
import {
  caseFromRun,
  compareReports,
  defineScorer,
  exactMatch,
  type Feedback,
  runGoldenSet,
  scoredAgent,
  trajectoryMatch,
} from '@lugos/evals'
import { fakeModel, fixedClock, sequentialIds } from '@lugos/testing'

const orderStatus: Tool = {
  name: 'orderStatus',
  description: 'Read the status of an order.',
  inputSchema: { type: 'object', properties: { order: { type: 'string' } }, required: ['order'] },
  effect: 'read',
  execute: () => ({ status: 'shipped' }),
}
// Each version looks the order up, then answers; a scripted model plays the answer.
const reply = (answer: string): ModelStreamPart[][] => [
  [
    { type: 'tool-call', callId: 'c1', name: 'orderStatus', input: '{"order":"A1"}' },
    { type: 'finish', finishReason: { unified: 'tool-calls' } },
  ],
  [
    { type: 'text-delta', delta: answer },
    { type: 'finish', finishReason: { unified: 'stop' } },
  ],
]
const helpDesk = (answer: string) =>
  defineAgent({
    name: 'help-desk',
    model: fakeModel(reply(answer)),
    tools: [orderStatus],
    budget: { maxSteps: 3 },
    clock: fixedClock(0),
    ids: sequentialIds('run-'),
  })

// 1. In production: the stream never waits for scoring; records go to your store.
const stored: Feedback[] = []
const production = scoredAgent(helpDesk('Order A1 has shipped.'), {
  scorers: [defineScorer({ name: 'answered', score: ({ result }) => ({ score: result.output ? 1 : 0 }) })],
  sample: () => true, // your rate: every run here
  sink: (records) => {
    stored.push(...records)
  },
  clock: fixedClock(Date.UTC(2026, 11, 3)),
})
const events: AgentEvent[] = []
for await (const event of production.run('Where is order A1?')) events.push(event)
await production.flush()
console.log(stored) // [{ runId: 'run-1', name: 'answered', at: …, value: 1 }]

// 2. A good run becomes a case: its input, its output and its tool calls are the expectation.
const recorded = caseFromRun({ id: 'order-status', input: 'Where is order A1?', events })
console.log(recorded.expected.trajectory) // [{ name: 'orderStatus', input: { order: 'A1' } }]

// 3. Each version runs every case three times; 4. the reports are compared case by case.
const evaluate = (answer: string) =>
  runGoldenSet({
    cases: [recorded],
    run: () => helpDesk(answer).run(recorded.input),
    scorers: [exactMatch(), trajectoryMatch({ order: 'same' })],
    trials: 3,
  })
const last = await evaluate('Order A1 has shipped.')
const next = await evaluate('It is on its way.')
console.log(next.scorers.trajectoryMatch?.mean, next.scorers.exactMatch?.mean) // 1 0
console.log(compareReports(last, next).scorers.exactMatch?.regressed) // ['order-status']
```

- **Online scoring** runs on your thread: a scorer's synchronous work delays the consumer, so keep it cheap or asynchronous. Failures go to `onError`, never to the user; a full queue drops runs through `onDrop`.
- **A case from a run** keeps the tool calls the model asked for, in order. `trajectoryMatch` decides how strict to be: the same order, any order, or only the expected calls, with arguments exact, partial or ignored.
- **Trials** expose a flaky agent: the report gives each case's trials and statistics, and the suite's pass@k and pass^k. `compareReports` adds a sign test, and a bootstrap interval when you pass a random source.
- **Scores as records**: `feedbackFrom` and `formatFeedback` write them as JSONL, and `evaluationEvent` of `@lugos/otel` turns one into an OpenTelemetry event.
- **A judge model** grades what no rule can: `judgeScorer` and `pairwiseJudge` take your model, rubric and budget. Check a judge against human labels with `agreement` before trusting it in CI.

## Failure cases

```ts runnable
import { LugosConfigError } from '@lugos/core'
import { checkThresholds, citationsInContext, defineScorer, readCases, runGoldenSet } from '@lugos/evals'

// A regression: the reply cites a passage the run never retrieved.
const report = await runGoldenSet({
  cases: [{ id: 'q1' }, { id: 'q2' }],
  run: (testCase) => [
    { type: 'run.started', runId: `run-${testCase.id}`, agent: 'help-desk' },
    {
      type: 'tool.result',
      result: { callId: 'c1', name: 'search', kind: 'value', output: { abstain: true, passages: [] } },
    },
    { type: 'run.finished', stopReason: 'end', output: testCase.id === 'q1' ? 'Yes [acme-refunds#0].' : 'No.' },
  ],
  scorers: [
    citationsInContext({
      cited: ({ output }) => (output === 'Yes [acme-refunds#0].' ? ['acme-refunds#0'] : []),
      tool: 'search',
    }),
  ],
})
console.log(report.scorers.citationsInContext) // { mean: 0, scored: 1, notScored: 1 }
console.log(checkThresholds(report, { citationsInContext: 0.95 })[0]?.passed) // false

// No scored case at all: the check fails with a reason, it never reads as a perfect score.
const empty = await runGoldenSet({
  cases: [{ id: 'q1' }],
  run: () => [{ type: 'run.finished', stopReason: 'end', output: 'No citation.' }],
  scorers: [citationsInContext({ cited: () => [] })],
})
console.log(checkThresholds(empty, { citationsInContext: 0.5 })[0]) // { …, mean: null, passed: false, reason: 'no scored case' }

// Datasets and scorers that can never be right throw LugosConfigError.
const mistakes = [
  () => readCases('{"id":"q1"}\n{"question":"no id"}\n'), // line 2 has no string id
  () => checkThresholds(report, { unknownScorer: 1 }),
]
for (const mistake of mistakes) {
  try {
    mistake()
  } catch (error) {
    console.log(error instanceof LugosConfigError, error instanceof Error ? error.message : '')
  }
}
const outOfRange = defineScorer({ name: 'broken', score: () => ({ score: 2 }) })
await runGoldenSet({ cases: [{ id: 'q1' }], run: () => [], scorers: [outOfRange] }).catch((error) =>
  console.log(error instanceof LugosConfigError), // true: a score must lie in [0, 1]
)
```

- **A score below its threshold** is a value: `checkThresholds` returns `passed: false`, and your CI script decides to fail.
- **Not scored** is never 0: a case without a label, without a citation, or whose retrieval result was truncated (so a passage may be hidden) is counted in `notScored`. A scorer with no scored case at all fails its threshold with `mean: null` and the reason `no scored case`.
- **A dataset line that cannot be a case** (not a JSON object, no string `id`, a non-boolean `shouldAbstain`, a repeated `id`) throws `LugosConfigError` naming its line, counted from 1.
- **Configuration mistakes** throw `LugosConfigError`: duplicate case ids or scorer names, a threshold naming a scorer the report lacks, and a scorer returning a score outside [0, 1].
- **A run that fails** (a `run.error`) is still scored: its result has no output, so an abstention or citation scorer judges what it can. Write a scorer of your own when failures need their own column.

## Next guide

Your agent is measured; now put it in front of users. The [ag-ui guide](ag-ui.md) streams a run to a web client over AG-UI, with approvals answered from the browser.
