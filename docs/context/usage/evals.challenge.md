# Challenge: `@lugos/evals` usage suite (M10, T4)

Challenger's report on the suite of commit `f51523e` (branch `m10/evals`): the writer's registry [evals.md](evals.md), the catalogue [scripts/faults/evals.json](../../../scripts/faults/evals.json) and the reports [evals.baseline.json](evals.baseline.json) and [evals.writer.json](evals.writer.json). The writer answers once.

## Replay of the catalogue

`bun scripts/faults.ts evals` in the pinned Bun image, on the committed suite: **36 caught, 0 survived, 0 build errors**. Every fault caught in the baseline is caught now (FR-USE4, G-1 holds). The writer's stronger claim also holds: each of the 36 faults fails at least one test of `test/usage/` (checked on the failing-test names of the report), so none is caught by an internal test alone.

Other claims checked:

| Claim | Check | Result |
|---|---|---|
| 24/24 exports used | `bun scripts/check-usage.ts` | `usage: @lugos/evals .: 24/24 used, 0 excluded, 0 missing`; `exclusions.json` is `{}` |
| Criterion IDs carried | `bun scripts/check-criteria.ts` | M2 34/34, M4 33/33; FR-EV1..3 and FR-SC1..4 each carried once, by a usage test |
| 25 tests before, 38 after (22 usage, 16 internal) | `it(` count at `67d009e` and in the runner output | 3+4+1+6+4+7 = 25 before; 22 + 16 after |
| Usage tests alone give 0 % on `src/` | Vitest coverage on `packages/evals/test/usage` alone, Node 22 | 0 % lines and branches; the per-package threshold fails |
| The internal tests are needed for the threshold | coverage with two of the three internal files | 59 % lines / 45 % branches without `internal/scorers.test.ts`; 74 % / 73 % without `internal/reports.test.ts`: each file is needed |
| Node suite and thresholds green | `scripts/ci-local.sh test-node` | exit 0; `evals/src/domain` 100 % lines, 97.95 % branches, `evals/src/runtime` 100 % |
| No regression test of a fixed defect deleted (G-2) | issue ids, "regression", `denyNetwork` in the deleted lines | none; the only deleted test without a replacement (`unit/entry-point.test.ts`) asserted the export list, now guarded by the `api/` snapshot and `check-usage` |
| README links the usage tests (FR-USE8) | `packages/evals/README.md` line 7 | yes |

## Planted faults

Ten faults outside the catalogue, each a bug a user meets through the public API and that the README or the guide promises. They were run with the runner (catalogue swapped in, then `git checkout scripts/faults/evals.json`; the tree is clean). **2 caught, 8 survived.**

| Id | File | Guarantee | Outcome |
|---|---|---|---|
| ch-by-name-locale-order | `domain/report.ts` | scorers sorted by name in code-unit order (README, `formatReport`) | survived |
| ch-markdown-backslash-not-escaped | `domain/markdown.ts` | a cell cannot break the table (an id holding a backslash before a pipe renders as an escaped backslash then a bare pipe; see C9) | survived |
| ch-passages-error-results-counted | `domain/passages.ts` | only value results count as retrieval | survived |
| ch-passages-abstain-not-required | `domain/passages.ts` | without `tool`, only results with the citation shape `{ abstain, passages }` count | survived |
| ch-forbidden-tool-option-ignored | `runtime/scorers.ts` | `noForbiddenSource({ tool })` reads only that tool | survived |
| ch-golden-set-cases-concurrent | `runtime/golden-set.ts` | cases run one after another (README, guide step 2) | survived |
| ch-schema-valid-async-ignored | `runtime/scorers.ts` | `schemaValid` takes any Standard Schema, an asynchronous `validate` included | caught, **by the internal test only** |
| ch-citations-tool-option-ignored | `runtime/scorers.ts` | `citationsInContext({ tool })` reads only that tool (control) | caught (2 usage tests, 1 internal) |
| ch-abstention-accessor-gets-no-events | `domain/scorers.ts` | `abstained(run)` receives the run's events | survived |
| ch-citations-denominator-counts-retrieved | `domain/scorers.ts` | the score is the share of distinct *cited* ids that were retrieved | survived |

## Findings

No blocking finding: G-1, G-2, FR-USE1/2 and FR-USE8 hold, and the replay matches the baseline.

**C1 (should-fix). The FR-SC2 test cannot tell "share of cited ids retrieved" from a denominator that also counts retrieved passages.** `ch-citations-denominator-counts-retrieved` (`/ Math.max(ids.size, known.size)` at `src/domain/scorers.ts:35`) survives: the FR-SC2 run retrieves 3 passages and cites 4 distinct ids, so both formulas give 0.5 (`usage/check-that-citations-were-retrieved.test.ts:51-61`). *Expected:* add a run that cites 1 of 3 retrieved passages and expect `{ score: 1 }`: this is the criterion's own *then* clause and the most common real run.

**C2 (should-fix). `noForbiddenSource`'s `tool` option is not tested anywhere.** `ch-forbidden-tool-option-ignored` survives the whole suite, internal tests included; the guide uses `tool: 'search'` with this scorer. *Expected:* in `usage/forbid-sources.test.ts`, a run with a truncated or forbidden result from another tool, scored with `tool: 'search'`, giving a score instead of not scored (or 0).

**C3 (should-fix). The test name claims more than its body proves for error results.** `usage/check-that-citations-were-retrieved.test.ts:65` says "only the value results of that tool count as retrieved", but its error result's output is `{ code, message }` (line 71), which is not in the citation shape and is skipped whatever its `kind`; `ch-passages-error-results-counted` survives. *Expected:* make the error result's output citation-shaped (holding a cited id), or drop "error results" from the name.

**C4 (should-fix). Sequential execution, promised twice, is untested.** README line 150 and guide step 2 ("Cases run one after another, … so a deterministic run gives the same report"); `ch-golden-set-cases-concurrent` (a `Promise.all` over the cases) survives. A user with a shared store or a rate-limited model depends on it. *Expected:* in `usage/run-a-golden-set-and-read-its-report.test.ts`, an asynchronous `run` that logs start and end per case and expects `start q1, end q1, start q2, end q2`.

**C5 (should-fix). The abstention accessor's `events` are never used by a usage test.** `ch-abstention-accessor-gets-no-events` survives: every `abstained` reads `result.output` only. The natural definition for a retrieval agent (the retrieval tool returned `abstain: true`, the field of the citation shape) needs the events. *Expected:* `usage/score-abstention.test.ts` shows (or adds) an `abstained` that reads the run's `tool.result` events; it also documents the more robust practice than matching a fixed refusal text.

**C6 (should-fix). Asynchronous Standard Schemas are documented and guarded only by an internal test the registry keeps "for coverage".** `ch-schema-valid-async-ignored` fails only `internal/scorers.test.ts > schemaValid > scores a synchronous and an asynchronous Standard Schema`. The `ValidatingSchema` type admits a `Promise`, and the registry row for that test gives Node coverage as the only reason. *Expected:* add an asynchronous validator to `usage/validate-structured-output.test.ts` (the hand-written schema can be `async`), or record in the registry that the internal test is the sole guard of that behaviour.

**C7 (should-fix). `cited` with a predicate is silently ignored, and the guide passes it.** With `forbidden` a function, `forbiddenIds` is `[]` (`src/domain/scorers.ts:55`), so a cited id that was not retrieved is never checked; the guide's complete program passes `cited` with a predicate (`docs/guides/evals.md:92`) and step 3 says "scores 0 when any retrieved or cited passage is forbidden". No usage test shows this. *Expected:* `usage/forbid-sources.test.ts` documents it (a predicate plus `cited`: an unretrieved forbidden citation scores 1), and the guide drops `cited` there or states it; whether `src/` should refuse the combination is a design question for the coordinator, not a test change.

**C8 (nit). Code-unit order is promised but not shown.** README line 151 ("sorted by name (code-unit order)"); `ch-by-name-locale-order` survives because every scorer name in the suite starts with a lowercase letter. *Expected:* a scorer name with a capital (`Relevance` before `faithfulness`) in `usage/render-a-report-as-markdown.test.ts` or `gate-ci-on-thresholds.test.ts`.

**C9 (nit). Cell escaping of backslashes is unguarded.** `ch-markdown-backslash-not-escaped` survives; the second test of `usage/render-a-report-as-markdown.test.ts` escapes a pipe and a line break but holds no backslash. *Expected:* a case id such as `a\|b` in that test.

**C10 (nit). The citation shape check is unguarded without a named tool.** `ch-passages-abstain-not-required` survives. *Expected:* in the "given no tool named" test, a tool whose output has `passages` but no boolean `abstain`, which does not count.

**C11 (nit). Two assertions document nothing.** `usage/forbid-sources.test.ts:65` checks that a variable annotated `Forbidden` extends `Forbidden`'s own definition; `usage/write-a-scorer-of-your-own.test.ts:80` asserts `bare.name` after the `@ts-expect-error`, while the user-visible consequence (scoring that scorer throws a `TypeError`, not a `LugosConfigError`) is not shown. *Expected:* drop them, or show what happens at scoring.

**C12 (nit). Coverage is not one of FR-USE5's keep reasons.** FR-USE5 lists a criterion ID, a regression or a contract case; the registry keeps 16 internal tests for the per-package Node threshold. The measurements above support keeping all three files (G-2), so the reason is sound, but the registry should cite G-2 and the measured coverage without each file, so that T5's minimality report does not flag them.

**C13 (nit, pre-existing, outside the writer's change).** The README's API table has a blank line between the `runGoldenSet` and `readCases` rows (`packages/evals/README.md` line 149 at `67d009e`), which ends the table; the last three rows render without a header. The guide's statement that a failed run (`run.error`) is still scored has no usage test; `write-a-scorer-of-your-own` shows only a `max_steps` stop.

## The challenger's catalogue

Run as `scripts/faults/evals.json` with `bun scripts/faults.ts evals`; the file was then restored with `git checkout`.

```json
[
  {
    "id": "ch-by-name-locale-order",
    "file": "packages/evals/src/domain/report.ts",
    "find": "(a < b ? -1 : 1)",
    "replace": "a.localeCompare(b)",
    "guarantee": "formatReport and checkThresholds sort scorers by name in code-unit order (README), not by locale",
    "outcome": "survived"
  },
  {
    "id": "ch-markdown-backslash-not-escaped",
    "file": "packages/evals/src/domain/markdown.ts",
    "find": "    .replace(/\\\\/g, '\\\\\\\\')\n",
    "replace": "",
    "guarantee": "formatReport escapes table cells so a case id or scorer name cannot break the table (a trailing backslash would escape the next pipe)",
    "outcome": "survived"
  },
  {
    "id": "ch-passages-error-results-counted",
    "file": "packages/evals/src/domain/passages.ts",
    "find": "if (event.type !== 'tool.result' || event.result.kind !== 'value') continue",
    "replace": "if (event.type !== 'tool.result') continue",
    "guarantee": "only value results of the retrieval tool count as retrieved; an error result is never retrieval",
    "outcome": "survived"
  },
  {
    "id": "ch-passages-abstain-not-required",
    "file": "packages/evals/src/domain/passages.ts",
    "find": "typeof output.abstain !== 'boolean' || ",
    "replace": "",
    "guarantee": "without a named tool, only results with the citation shape { abstain, passages } count as retrieval",
    "outcome": "survived"
  },
  {
    "id": "ch-forbidden-tool-option-ignored",
    "file": "packages/evals/src/runtime/scorers.ts",
    "find": "scoreForbidden(input, options.forbidden, options.cited, options.tool)",
    "replace": "scoreForbidden(input, options.forbidden, options.cited)",
    "guarantee": "noForbiddenSource with tool reads only that tool results; a truncated result of another tool does not unscore the run",
    "outcome": "survived"
  },
  {
    "id": "ch-golden-set-cases-concurrent",
    "file": "packages/evals/src/runtime/golden-set.ts",
    "find": "  const results: CaseScores[] = []\n  for (const testCase of set.cases) {\n    const events: AgentEvent[] = []\n    for await (const event of set.run(testCase)) events.push(event)\n    const input = { case: testCase, events, result: resultFromEvents(events) }\n    const scores: [string, ScoreResult][] = []\n    for (const scorer of set.scorers) scores.push([scorer.name, await scorer.score(input)])\n    results.push({ caseId: testCase.id, scores: Object.fromEntries(scores) })\n  }",
    "replace": "  const results: CaseScores[] = await Promise.all(\n    set.cases.map(async (testCase) => {\n      const events: AgentEvent[] = []\n      for await (const event of set.run(testCase)) events.push(event)\n      const input = { case: testCase, events, result: resultFromEvents(events) }\n      const scores: [string, ScoreResult][] = []\n      for (const scorer of set.scorers) scores.push([scorer.name, await scorer.score(input)])\n      return { caseId: testCase.id, scores: Object.fromEntries(scores) }\n    }),\n  )",
    "guarantee": "runGoldenSet runs the cases one after another (README, guide step 2)",
    "outcome": "survived"
  },
  {
    "id": "ch-schema-valid-async-ignored",
    "file": "packages/evals/src/runtime/scorers.ts",
    "find": "const { issues } = await schema['~standard'].validate(input.result.output)",
    "replace": "const validated = schema['~standard'].validate(input.result.output)\n      const { issues } = validated instanceof Promise ? { issues: undefined } : validated",
    "guarantee": "schemaValid accepts any Standard Schema, including one whose validate is asynchronous",
    "outcome": "caught"
  },
  {
    "id": "ch-citations-tool-option-ignored",
    "file": "packages/evals/src/runtime/scorers.ts",
    "find": "scoreCitations(input, options.cited, options.tool)",
    "replace": "scoreCitations(input, options.cited)",
    "guarantee": "citationsInContext with tool reads only that tool results (control)",
    "outcome": "caught"
  },
  {
    "id": "ch-abstention-accessor-gets-no-events",
    "file": "packages/evals/src/domain/scorers.ts",
    "find": "abstained({ events: input.events, result: input.result })",
    "replace": "abstained({ events: [], result: input.result })",
    "guarantee": "abstainedCorrectly passes the run (its events and result) to the caller abstained accessor",
    "outcome": "survived"
  },
  {
    "id": "ch-citations-denominator-counts-retrieved",
    "file": "packages/evals/src/domain/scorers.ts",
    "find": ".length / ids.size",
    "replace": ".length / Math.max(ids.size, known.size)",
    "guarantee": "citationsInContext is the share of distinct cited ids that were retrieved: retrieving more passages than cited does not lower it",
    "outcome": "survived"
  }
]
```

## Answer

The writer's single round (T4), in the commit after `990a312`. The answer is also built on the coordinator's change 44883bc: the usage tests now count toward the Node coverage of `src/`. Alone they give 100 % of lines and 99 % of branches of `packages/evals/src`, so the 16 internal tests and `test/support/runs.ts` are deleted. The suite is 26 usage tests in 9 files. Catalogue: 36 caught, 0 survived ([evals.writer.json](evals.writer.json)). The challenger's ten faults, rerun on the final suite: 10 caught, 0 survived ([evals.challenge.writer.json](evals.challenge.writer.json)).

| Finding | Answer |
|---|---|
| C1 | Fixed. FR-SC2 also scores a run that retrieved three passages and cites one, giving `{ score: 1 }`; it catches ch-citations-denominator-counts-retrieved. |
| C2 | Fixed. New forbid-sources test "given the retrieval tool named, when another tool returns a draft or a truncated result…": with `tool: 'search'` the run scores 1, and without `tool` it is not scored. It catches ch-forbidden-tool-option-ignored. |
| C3 | Fixed. The error result in "given the retrieval tool named…" now has the citation shape and holds a cited id; it catches ch-passages-error-results-counted. |
| C4 | Fixed. New run-a-golden-set test "given an asynchronous run function…" logs `start`/`end` per case and expects them in sequence; it catches ch-golden-set-cases-concurrent. |
| C5 | Fixed. New score-abstention test: `abstained` reads the search tool's `abstain: true` from the run's events, and the score follows the tool, not the wording of the answer. It catches ch-abstention-accessor-gets-no-events. |
| C6 | Fixed. The hand-written validator of validate-structured-output is now `async`; it catches ch-schema-valid-async-ignored without the deleted internal test. |
| C7 | Fixed in tests and text, behaviour left as is. New forbid-sources test "given a predicate and a cited accessor…" shows that an unretrieved forbidden citation scores 1 with a predicate and 0 with a list. The guide's program no longer passes `cited` with the predicate, and step 3 and the README row state the rule. Whether `src/` should refuse or support the combination is left to the coordinator. |
| C8 | Fixed. gate-ci-on-thresholds names a scorer `Judged`, which sorts before `faithfulness`; it catches ch-by-name-locale-order. |
| C9 | Fixed. The case id of the second render test holds a backslash before the pipe; the expected cell is `q\\\|1 second line`. It catches ch-markdown-backslash-not-escaped. |
| C10 | Fixed. The "given no tool named" test adds a `notes` result with `passages` but no `abstain`, which does not count (score 2/3); it catches ch-passages-abstain-not-required. |
| C11 | Fixed. The `expectTypeOf` on `Forbidden` is dropped (`Forbidden` is still used to annotate the predicates and the list). The bare-number scorer now shows what scoring it does: it rejects with a `TypeError`, not a `LugosConfigError`. That is recorded in the registry as an open question for the coordinator, not a test change. |
| C12 | Fixed, moot. No internal test remains. The registry gives the coverage measured with the usage tests alone and the reason each internal test was deleted. |
| C13 | Fixed. The blank line in the README's API table is removed. write-a-scorer-of-your-own scores a failed run (`run.error`): its result carries the error and no output, and the scorer returns not scored. |
