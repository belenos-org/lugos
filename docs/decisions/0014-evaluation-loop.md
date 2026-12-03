# ADR 0014 — The evaluation loop from production runs (M11)

- **Status:** Accepted (2026-12-03) by the maintainer, including the evals size target of 1,400 lines. Proposed the same day and revised after two independent reviews: the first gave verdict "revise", with B1 to B3, I1 to I6 and M1 to M14; its delta review also gave "revise", with three findings partly fixed, then B4 to B7, I7 to I9 and M15 to M23. All are applied.
- **Decider:** the maintainer.
- **Sources:**
  - **Plan and earlier ADRs:**
    - the roadmap row M11 in `plan.md`, and the M11 specification;
    - [ADR 0004](0004-tools-retrieval-approvals-scorers.md), section 5: deterministic scorers in M2;
    - [ADR 0007](0007-trusted-conversation.md), section 5: the packaged judge deferred until a criterion needs it, and because evals would pass 400 lines;
    - [ADR 0010](0010-mcp-client-and-otel.md): `@lugos/otel`, GenAI conventions `v0.1.0`, and statuses and events never built from messages (line 150).
  - **The code at `a391a01`:**
    - `packages/evals/src/runtime/golden-set.ts:22-45`;
    - `packages/evals/src/domain/score.ts:9-18`;
    - `packages/evals/src/domain/report.ts:8-25`;
    - `packages/core/src/domain/transition.ts:540-557` and `:836-871`;
    - `packages/core/src/runtime/agent.ts:19`, `:147-152` and `:230`;
    - `packages/otel/src/runtime/traced.ts:34-127`;
    - `scripts/lib/size.ts:28`.
  - **The OpenTelemetry GenAI semantic conventions `v0.1.0`:** the repository `open-telemetry/semantic-conventions-genai`, 2026-11-21, `model/gen-ai/events.yaml:75-100`. They define the event `gen_ai.evaluation.result`, status Development.
  - **Published work on judges and evaluation statistics:**
    - Zheng et al. 2023 (arXiv:2306.05685);
    - Wang et al. 2023 (arXiv:2305.17926);
    - Kim et al. 2023 (arXiv:2310.08491);
    - Thakur et al. 2024 (arXiv:2406.12624);
    - Raina et al. 2024 (arXiv:2402.14016);
    - Chen et al. 2021 (arXiv:2107.03374);
    - Yao et al. 2024 (arXiv:2406.12045);
    - Miller 2024 (arXiv:2411.00640);
    - Bowyer et al. 2025 (arXiv:2503.01747);
    - Cohen 1960 (*Educational and Psychological Measurement* 20(1)).

## Context

M11 closes the loop between production and evaluation:

- a finished run becomes a dataset case;
- runs are scored offline and online;
- scores become records that open tools can display;
- two reports can be compared.

Market products keep most of this loop behind a hosted server.

Five facts from the code constrain the design:

1. **Size.** `@lugos/evals` stands at 391 of its 400 non-test lines.
2. **The run's input appears in no event.** It exists only in three places:
   - the caller's own call;
   - `ConversationExchange`;
   - an ended durable `RunRecord`. There it sits in `state.conversation.input` when the run belongs to a conversation, and otherwise in the user message right after the system message. A conversation's loaded history is spliced in before that message (`transition.ts:836-848`).
3. **The dependency graph keeps evals and otel apart.** evals imports only the core, and otel only the core and `@opentelemetry/api`. Neither may import the other. `@opentelemetry/api` has no logs API.
4. **evals has no ambient effect.** It reads no clock and no randomness, and starts no timer. Neither evals nor otel starts a timer, and no package starts one on import. Note that `defineAgent` defaults to `systemClock` and `randomIds`.
5. **A `RunHandle` has a single consumer.** An observer therefore wraps the agent, as `tracedAgent` does. Today a scorer that throws rejects the whole of `runGoldenSet`.

## Decisions

### 1. One package, a target of 1,400 lines, two tripwires and a cut list

Everything goes into `@lugos/evals`. Its target rises from 400 to **1,400** non-test lines.

The estimate is about 940 lines, so evals would end near 1,330.

| Part | Lines | Task |
|---|---|---|
| Report shapes, not-scored codes, `formatReport` and `checkThresholds` changes | 60 | T2 |
| Cases from runs, `formatCases` | 70 | T2 |
| Trajectory scorer, including bipartite matching | 110 | T2 |
| Judge scorer, pairwise judge, schema and validator, `agreement` | 190 | T3 |
| Trials, concurrency, statistics | 130 | T4 |
| Heuristic and summary scorers | 80 | T4 |
| Feedback records | 40 | T5 |
| Comparison, `formatComparison` | 110 | T6 |
| Online scoring | 150 | T7 |
| **Total** | **940** | |

The tripwires are measured by `report-size`, each at the plan plus 10 %:

- **First tripwire.** Once T2, T3 and T4 are all closed, evals must be at or under **1,095** lines: 391 + 640 × 1.1.
- **Second tripwire.** Once T2 to T6 are closed, evals must be at or under **1,260** lines: 391 + 790 × 1.1.

If a tripwire is passed, work stops and an amendment chooses one of two answers:

- **Cut**, in this order:
  1. the bootstrap interval, about 25 lines;
  2. `regexMatch`, about 10 lines;
  3. `embeddingSimilarity`, about 20 lines.
- **Split** online scoring and the judges into a second package.

The split is not chosen now. With it, users would install two packages for one loop, and the scorer types would become a package edge. Cutting before any tripwire is passed would save about 55 lines, not enough to keep the target near 1,300.

`@lugos/otel` keeps its target of 400. It stands at 339 today and about 365 after this milestone. `design.md` (the package table) is updated.

### 2. Shapes: additive, and the default report does not change

**Cases.**

- `EvalCase` gains `expected?: { output?: JsonValue; trajectory?: readonly TrajectoryEntry[] }`.
- `TrajectoryEntry` is `{ name, input: JsonValue }` or `{ name, raw: string }`.
- `readCases` checks `expected` when it is present: it must be an object, and its `trajectory` an array of entries. It reports a bad shape with the line number, as it already does for `shouldAbstain`.

**Scores.**

- `ScoreResult` keeps `{ score } | { notScored }`. Both branches gain optional fields: `explanation`, `label` and `usage` (the judge's own usage).
- The not-scored branch also gains `code`. It is one of `not_applicable`, `output_invalid`, `judge_failed` or `scorer_failed`. Existing scorers set no code, which is read as `not_applicable`.

**Case scores.** `CaseScores` gains three optional fields, all off by default:

- `runId`, taken from `run.started`, only with the option `runIds: true`. Run ids depend on the caller's id source, so a default report never carries them.
- `trials`, a list of `{ runId?, scores }`, present only when `trials > 1`. Here `runId` too appears only with `runIds: true`.
- `stats`, per scorer: `{ n, passes, mean, variance, flaky }`, present only when `trials > 1`.

With trials, `scores` holds each scorer's case mean as `{ score }`. A case whose trials are all not scored gets the code of its last trial.

**Report.** `GoldenSetReport` gains two optional fields:

- `summaries` (summary scorer name to `ScoreResult`);
- `suite`, per scorer: `{ mean, standardError, wilson?, passAtK, passHatK }`.
  - `passAtK` and `passHatK` are arrays indexed k − 1, for k = 1 … `trials`; an entry is `null` when no case has n ≥ k.
  - `suite` is computed only when the caller passes `trials` or `passAt`, whatever their value.

**Thresholds.** `checkThresholds` reads `summaries` in the same key space as scorers. A name shared by a scorer and a summary scorer throws `LugosConfigError` when the run starts.

**Default report.** With no new option, the report, `formatReport` and `checkThresholds` give output deep-equal to 0.9.0's. The recorded `examples/golden-live/report.json` stays valid.

**Word.** The value a case expects is its **expected** value. The word *reference* is not used, so it cannot be confused with `RunResult.output`, which holds the actual value.

### 3. Cases from runs: the input is given or read from the right place, never guessed

`caseFromRun` takes one of two forms.

**From events: `{ id, input, events }`.**

- The input is the caller's. An empty string throws `LugosConfigError`.
- The expected output is the one carried by `run.finished`.
- The trajectory is built from the `tool.call` events, in order.

**From a record: `{ record, id? }`.**

- `id` defaults to `record.runId`.
- The input is `state.conversation.input` when the record has a conversation. Otherwise it is the first user message after the system message, or the first message when the agent has no instructions. It is never "the first user message" of a conversation.
- A record whose `status` is not ended throws `LugosConfigError`; this covers `running` and `interrupted`.
- The expected output is `end.output`.
- The trajectory is built from the tool-call parts of the assistant messages that follow the input message.

**In both forms:**

- A run that did not end with stop reason `end` throws `LugosConfigError`, naming the stop reason or error code. This covers a `run.error`, an `end.error`, `max_steps`, a budget stop and a missing `run.finished`. A case records a successful run.
- The system message is never copied, because it holds trusted instructions and not data.
- A trajectory entry is `{ name, input }`, with the tool call's input parsed as JSON. If that text does not parse, the entry is `{ name, raw }`. The text `abc` and the JSON string `"abc"` stay distinct.
- The trajectory records what the model asked for: denied calls are included, and approval edits are ignored. It evaluates the model's decisions, not what ran.

`formatCases(cases)` writes JSONL text that `readCases` reads back deep-equal. This is a property test. lugos writes no file.

### 4. Trajectory scorer

`trajectoryMatch({ order, args, tools })` compares the run's `tool.call` entries, built as in section 3, with `case.expected.trajectory`. It lives in the pure domain layer.

Trajectories are **multisets**: a call repeated twice must be matched twice. The four orders are named from the actual run:

- `same`: the same calls in the same order, with the same length.
- `anyOrder`: a perfect matching exists between actual and expected calls.
- `includes`: every expected call is matched to a distinct actual call; extra actual calls are allowed.
- `onlyExpected`: every actual call is matched to a distinct expected call; expected calls may be missing.

For the last three, matching is a **maximum bipartite matching** (augmenting paths). A call is compatible with another when the names are equal and the arguments match. Greedy first-match is not used, because it gives false negatives.

Argument modes:

- `exact` (the default): deep equality.
- `ignore`: arguments are not compared.
- `partial`: recursive on objects (every expected key is present and its value matches partially) and exact on arrays and scalars.
- An entry with `raw` input matches only another `raw` entry with the same text under `exact` or `partial`.

`tools` holds overrides per tool name: either an argument mode or a comparator `(actual, expected) => boolean`. An override wins over the global mode.

The score is 1 or 0. A case without `expected.trajectory` is not scored, with code `not_applicable`.

The decision table is part of the specification (FR-EVL6).

### 5. The judge scorer: a lugos agent on the caller's model, with an explicit clock and ids

`judgeScorer({ name, model, rubric, budget, scale, clock?, ids? })` builds an agent. `scale` is `{ kind: 'score' }` (a number in [0, 1]) or `{ kind: 'labels', labels: { [label]: number in [0, 1] } }`. The scorer builds an agent with `defineAgent`, configured as follows:

- `instructions` is the caller's rubric. It is the only system text.
- `toolChoice` is `'none'`, and the agent has no tools.
- `output` is a schema that lugos fixes: `{ reasoning: string, score: number in [0, 1] }`, or `{ reasoning, label: one of the scale's labels }`.
  - The schema is passed as `{ schema, validate }`, with a validator written by hand in evals, so no new dependency is needed.
  - `validate` returns the very object it received, because the core types the output only when `Object.is` holds (`agent.ts:149-152`).
  - A test checks that the JSON Schema sent to the model and the validator accept the same fixture replies.
- `reasoning` comes first: the explanation precedes the verdict.
- `clock` and `ids` are passed through. Without them, the core's defaults apply: `systemClock` and `randomIds`. They are core defaults that the caller can replace; evals itself still reads no clock and no randomness. Tests pass `fixedClock` and `sequentialIds`.

The judged material is the case input, the actual output, the case's `expected.output` and, optionally, the trajectory. It goes only in the run's user message, as one JSON document introduced as data to evaluate.

The judge's result is handled as follows:

| Outcome | Result |
|---|---|
| Reply in the schema | `{ score }`, or the label's mapped score, with `explanation` (the reasoning), `label` and the judge's `usage` |
| `output_invalid` (not JSON, or outside the schema) | not scored, code `output_invalid` |
| Any other `run.error`, or a stop reason other than `end` (budget, `max_steps`, model error, a reply with a tool call, which loops until `max_steps`) | not scored, code `judge_failed`, with the stop reason or error code as the reason |

**Pairwise judge.**

- `pairwiseJudge({ name, model, rubric, budget, clock?, ids? })` returns `compare({ input, baseline, candidate })`. It resolves to `{ verdict, raw }`, or to `{ notScored, code, reason }` when one order fails.
  - `verdict` is `'baseline'`, `'candidate'` or `'tie'`.
  - `raw` holds the two verdicts, already mapped back to baseline and candidate.
- Each order makes one judge run:
  - the first run shows the baseline first;
  - the second run shows the candidate first, and its "first" verdict is mapped back to `'candidate'`.
- A verdict counts only when both orders agree; otherwise the result is a tie.
- If one order fails as in the table above, the comparison is not scored.
- In a golden set, `pairwiseScorer(compare, baselineOf)` reads the baseline from the case with the caller's `baselineOf(case)`. A case without a baseline is not scored. The scores are:
  - candidate = 1;
  - tie = 0.5;
  - baseline = 0.

**Agreement.**

`agreement(pairs)` takes pairs of nominal labels `{ id, judge, human }`. It returns:

- percent agreement;
- Cohen's kappa: κ = (p_o − p_e)/(1 − p_e). It is `null` when p_e = 1.

Duplicate ids throw `LugosConfigError`. Mapping numeric scores to labels is the caller's job.

**Injection.** Prompt injection into a judge cannot be fully prevented. The README says so, and recommends pairwise or expected-based judging for gates.

### 6. Feedback records and the OpenTelemetry evaluation event: no content by default

The record is `Feedback = { runId, name, at, value?, label?, explanation?, error?, reason?, traceId?, spanId?, responseId? }`, with these sources:

- `at` comes from the caller's `Clock`.
- `error` is a not-scored code.
- `reason` is free text. It is written to JSONL only and never reaches OpenTelemetry.
- `traceId`, `spanId` and `responseId` are given by the caller through `link`, because lugos holds none of them.

Two functions build and write records:

- `feedbackFrom({ runId, scores, clock, link? })` returns one record per scorer. Here `link` is an object `{ traceId?, spanId?, responseId? }`.
- `formatFeedback` writes JSONL.

`@lugos/otel` adds `evaluationEvent(record, { content? })`. It returns `{ name: 'gen_ai.evaluation.result', attributes }`:

| Attribute | Source | When |
|---|---|---|
| `gen_ai.evaluation.name` | `name` | always |
| `gen_ai.evaluation.score.value` | `value` | when present |
| `gen_ai.evaluation.score.label` | `label` | when present |
| `gen_ai.response.id` | `responseId` | when present |
| `error.type` | `error`, when it is one of the four codes; any other value becomes `_OTHER`, the conventions' fallback | when present |
| `gen_ai.evaluation.explanation` | `explanation` | only when `content: 'event'`; the default is `'none'` |

The `reason` text is never mapped, which follows AGENTS.md (no content by default) and ADR 0010.

- The input is a structural type, so otel does not import evals.
- The caller emits the event through its own Logs API, under the scored span's context when it kept one. No dependency is added: `@opentelemetry/api-logs` stays out.
- `gen_ai.agent.id` is never set from a lugos run id.
- The README does not promise parenting; that is the caller's.

### 7. Trials, concurrency, errors and statistics

**Options of `runGoldenSet`.**

- **`trials`** (default 1). Each case runs `trials` times.
- **`passAt`** (default 1). A trial passes when its score is ≥ `passAt`.
- **`concurrency`** (default 1). At most `concurrency` runs are in flight at once. Trials of one case may run concurrently. Scoring counts as in flight until it settles.
  - Results are written by index, so the report is deep-equal for every `concurrency` setting.
  - If a `LugosConfigError` rejects the report, runs already in flight are awaited and their results discarded. No signal reaches `set.run`.
  - The README says that concurrent cases must not share one `fakeModel` script.

**Errors.**

- A scorer that throws an `Error` gives that case `{ notScored, code: 'scorer_failed' }`, with the message as the reason.
- A `LugosConfigError` still rejects the report, and so does an iterable from `run` that throws.

This is a behaviour change, and the changeset says so.

**Statistics**, computed per scorer:

- **Per case.**
  - `n` = scored trials (not-scored trials are excluded and counted apart);
  - `passes` = c, the trials ≥ `passAt`;
  - `mean` = the mean of the scored trials;
  - `variance` = the sample variance with n − 1, or `null` when n < 2;
  - `flaky` ⇔ 0 < c < n.
- **Suite mean and standard error.**
  - `mean` = the mean of the case means, over the N cases with n ≥ 1.
  - `standardError` = s/√N, where s is the sample standard deviation of the case means; it is `null` when N < 2.
  - Trials are averaged first (Miller 2024), so the error ignores the variance within a case, by design.
- **Wilson interval** at z = 1.959964, on the share of passing cases. It is given only when `trials = 1`. With repeated trials, the outcomes are correlated within a case and a Wilson interval over trials would under-cover.
- **`passAtK`** and **`passHatK`**, for k = 1 … `trials`:
  - pass@k of a case = 1 − Π_{i=n−c+1..n}(1 − k/i);
  - pass^k of a case = C(c, k)/C(n, k);
  - each is averaged over the cases with n ≥ k, and is `null` when there are none.

**Reference values in the tests:**

| Statistic | Input | Expected |
|---|---|---|
| pass@k | n = 5, c = 2, k = 2 | 0.7 |
| pass^k | n = 5, c = 2, k = 2 | 0.1 |
| Wilson | 8 passes of 10 | [0.4902, 0.9433] |
| Per-case variance | trials [1, 0, 1, 1] | mean 0.75, variance 0.25, flaky |
| Suite standard error | case means [1, 0.5, 0] | mean 0.5, SE 0.5/√3 ≈ 0.288675 |
| Sign test | m+ = 1, m− = 7 | p = 0.0703125 |
| Cohen's kappa | yes/yes 20, judge yes/human no 5, judge no/human yes 10, no/no 15 | p_o = 0.7, p_e = 0.5, κ = 0.4 |
| Bootstrap | B = 4 and a fixed `random` sequence | the values written in the test, worked by hand |

### 8. Report comparison

`compareReports(base, candidate, { random?, resamples?, level? })` works as follows.

- **Pairing.** Cases are paired by id, and scorers by name. Unpaired ids and scorers are listed apart, not compared. With trials, pairs use the case means.
- **Per scorer, it gives:**
  - the mean difference;
  - the cases improved and regressed;
  - an exact two-sided **sign test** on the discordant cases (ties dropped). With m+ and m− discordant cases in each direction and m = m+ + m−: p = min(1, 2·Σ_{i=0}^{min(m+, m−)} C(m, i)/2^m), and p = 1 when m = 0.
- **Bootstrap interval.** It is given only when the caller passes `random` and `resamples`; there is no default, since a resample count would be a policy. `random` returns values in [0, 1); a value outside that range throws `LugosConfigError`.
  - Each resample draws N indices with `floor(random()·N)`.
  - The interval is the nearest-rank percentile at `level` (default 0.95). With the sorted resample means d(1) … d(B): lower = d(⌈B(1 − level)/2⌉) and upper = d(⌈B(1 + level)/2⌉), with indices clamped to [1, B].
  - The same `random` sequence gives the same interval.
- `formatComparison` renders the comparison as deterministic Markdown.

Thresholds stay the caller's.

### 9. Online scoring off the hot path

`scoredAgent(agent, { scorers, sample, sink, clock, link?, maxPending?, onError?, onDrop? })`, where `link` is a function `(runId) => { traceId?, spanId?, responseId? }`, wraps `run`, as `tracedAgent` does. It re-yields every event unchanged, owns its iteration, and handles `result` consumers and an early `break` the same way.

- **Which runs are scored.** A run is scored when its stream ends with `run.finished` or `run.error`, except a `run.finished` with stop reason `interrupted`: that run is scored once, when its resume ends. A run aborted by `break` is not scored.
- **The scorer's input.** Scorers receive `case = { id: runId }`, the events and the result. A scorer that needs an expected value therefore reports not scored.
- **At the end of a run,** it:
  1. calls `sample(run)` inside `try`. Its argument is the scorer input `{ case: { id: runId }, events, result }`. There is no default rate: a throwing `sample` counts as false and is reported.
  2. starts the scoring promise without awaiting it, unless `maxPending` scorings are already pending (default 64, a memory bound like `maxParallelTools`). Otherwise it drops the scoring and calls `onDrop`.
  3. returns.
- **Where results go.** Results go to the caller's `sink` as `Feedback`. Failures of a scorer, of `sink` or of `onDrop` go to `onError`; a throwing `onError` is swallowed. No path can raise an unhandled rejection.
- **What "off the hot path" means.** The run's stream never awaits scoring. Synchronous work inside a scorer runs on the caller's thread before the consumer resumes; lugos starts no timer to defer it. The README says so.
- **`flush()`** resolves when nothing is pending.

### 10. Heuristic and summary scorers

The heuristic scorers are pure:

- `exactMatch`;
- `includes`;
- `jsonMatch`, with keys to ignore;
- `regexMatch`;
- `embeddingSimilarity`, on the caller's `EmbeddingPort`. Its score is max(0, cos). A zero vector gives not scored.

All of them compare against `case.expected.output`, and a case without one is not scored.

`defineSummaryScorer({ name, score(cases) })` adds scores computed over the whole report to `report.summaries`.

## Alternatives rejected

- **A logs dependency in otel** (`@opentelemetry/api-logs`): it is experimental, and it would be a new dependency. The caller's emitter does the same job.
- **Span events** (`span.addEvent`): OpenTelemetry is deprecating them in favour of log-based events (OTEP 4430).
- **Rebuilding a `fakeModel` script from events:** it loses information, since provider data and finish reasons are not in events. It would also make `@lugos/testing`, a test-only edge, a runtime one.
- **Greedy trajectory matching:** it gives false negatives once arguments are compared partially or by a comparator.
- **A Wilson interval over repeated trials:** it under-covers when outcomes within a case are correlated.
- **Defaults for the sampling rate, judge budget, rubric or bootstrap resamples:** these are policies, so the caller sets them.

## Consequences

- `scripts/lib/size.ts` sets evals to 1,400 (1,500 after the amendment of 2026-12-03), and `design.md` updates the evals row of the package table.
- The evals README:
  - drops the non-goal "No packaged LLM judge";
  - documents the injection risk, the synchronous part of online scoring, and why concurrent cases must not share a script.
- The API changes are additive (ADR 0013). `api/evals.d.ts` and `api/otel.d.ts` grow, and the minor changeset records the behaviour change for throwing scorers.
- `docs/standards.md` adds the `gen_ai.evaluation.result` event, marked Development.
- The glossary gains these terms:
  - *expected (value)*;
  - *trajectory*;
  - *trial*;
  - *pass@k*;
  - *pass^k*;
  - *flaky case*;
  - *judge scorer*, named so to avoid confusion with the independent acceptance judge;
  - *pairwise judge*;
  - *summary scorer*;
  - *comparison*;
  - *feedback record*;
  - *online scoring*.

## Amendment of 2026-12-03: the target rises to 1,500 lines

The second tripwire was passed: evals stood at 1,272 lines once T2 to T6 were done, against 1,260 (decisions, 3 Dec). Every task exceeded its estimate somewhat (T2 to T6 added 881 lines against 790 planned, +12 %), and online scoring (T7) would have brought evals to about 1,420. The maintainer chose to raise the target rather than to cut features or split the package:

- The evals target rises from 1,400 to **1,500** non-test lines (`scripts/lib/size.ts`).
- A third tripwire applies once T7 is closed: evals at or under **1,450** lines, that is 1,272 plus T7's 150 lines and 10 %, rounded. Passing it stops the work again for a new decision.
- The cut list and the split stay in reserve, in the same order.

The core still gains no line: the promise of a small core is unchanged.
