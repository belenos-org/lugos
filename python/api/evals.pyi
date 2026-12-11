# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
# lugos.evals: the declarations of __all__, from pyright --createstub (FR-LANG16).

# Agreement (lugos.evals._domain.agreement)
@dataclass(frozen=True, slots=True, kw_only=True)
class Agreement:
    """Observed agreement, and Cohen's kappa (None when chance agreement is 1)."""
    agreement: float
    kappa: float | None
    ...

# ArgsMode (lugos.evals._domain.trajectory)
ArgsMode: TypeAlias = Literal["exact", "ignore", "partial"]

# ArgsRule (lugos.evals._domain.trajectory)
ArgsRule: TypeAlias = ArgsMode | Callable[[JsonValue, JsonValue], bool]

# CaseScores (lugos.evals._domain.report)
@dataclass(frozen=True, slots=True, kw_only=True)
class CaseScores:
    """The scores of one case, keyed by scorer name, and its trials when there are several."""
    case_id: str
    run_id: str | None = ...
    scores: Mapping[str, ScoreResult]
    trials: tuple[TrialScores, ...] | None = ...
    stats: Mapping[str, TrialStats] | None = ...

# CitedAccessor (lugos.evals._domain.scorers)
CitedAccessor: TypeAlias = Callable[[RunResult], Sequence[str]]

# EvalCase (lugos.evals._domain.score)
@dataclass(frozen=True, slots=True, kw_only=True)
class EvalCase:
    """One case of a golden set: its id, the expected abstention if known, what it expects.

    An application adds its own fields in a subclass (a frozen, keyword-only dataclass).
    """
    id: str
    should_abstain: bool | None = ...
    expected: Expected | None = ...

# Expected (lugos.evals._domain.score)
@dataclass(frozen=True, slots=True, kw_only=True)
class Expected:
    """What a case expects: the run's output and the tool calls the model asks for."""
    output: JsonValue | Absent = ...
    trajectory: tuple[TrajectoryEntry, ...] | None = ...

# Feedback (lugos.evals._domain.feedback)
@dataclass(frozen=True, slots=True, kw_only=True)
class Feedback:
    """One scorer's result for one run: `value` when scored, else `error` and `reason`.

    `at` comes from the caller's clock.
    """
    run_id: str
    name: str
    at: int
    value: float | None = ...
    error: NotScoredCode | None = ...
    reason: str | None = ...
    label: str | None = ...
    explanation: str | None = ...
    trace_id: str | None = ...
    span_id: str | None = ...
    response_id: str | None = ...

# FeedbackLink (lugos.evals._domain.feedback)
@dataclass(frozen=True, slots=True, kw_only=True)
class FeedbackLink:
    """The caller's ids that tie a record to the scored run's trace, span or model response."""
    trace_id: str | None = ...
    span_id: str | None = ...
    response_id: str | None = ...

# Forbidden (lugos.evals._domain.scorers)
Forbidden: TypeAlias = Sequence[str] | Callable[[Passage], bool]

# GoldenSetReport (lugos.evals._domain.report)
@dataclass(frozen=True, slots=True, kw_only=True)
class GoldenSetReport:
    """The report of a golden set. Not-scored cases are counted apart, never as 0."""
    cases: int
    scorers: Mapping[str, ScorerSummary]
    results: tuple[CaseScores, ...]
    summaries: Mapping[str, ScoreResult] | None = ...
    suite: Mapping[str, SuiteStats] | None = ...

# JsonCase (lugos.evals._domain.dataset)
@dataclass(frozen=True, slots=True, kw_only=True)
class JsonCase(EvalCase):
    """A case read from JSONL: its typed fields, and `fields`, the line's object as read.

    `fields` holds every member of the line, the typed ones included, in the line's order; the
    other members are the caller's to check.
    """
    fields: Mapping[str, JsonValue]
    ...

# JudgeOptions (lugos.evals._runtime.judge)
@dataclass(frozen=True, slots=True, kw_only=True)
class JudgeOptions:
    """A judge agent: its name, the caller's model, rubric and budget, and optional clock and ids.

    The name is the scorer's and the agent's.
    """
    name: str
    model: ModelPort
    rubric: str
    budget: Budget
    clock: Clock | None = ...
    ids: IdGen | None = ...

# JudgeScale (lugos.evals._runtime.judge)
JudgeScale: TypeAlias = Literal["score"] | Mapping[str, float]

# LabelPair (lugos.evals._domain.agreement)
@dataclass(frozen=True, slots=True, kw_only=True)
class LabelPair:
    """One item labelled by the judge and by a human."""
    id: str
    judge: str
    human: str
    ...

# NotScored (lugos.evals._domain.score)
@dataclass(frozen=True, slots=True, kw_only=True)
class NotScored:
    """Why the run was not scored, which is never 0, and the code of that reason."""
    not_scored: str
    code: NotScoredCode | None = ...
    explanation: str | None = ...
    label: str | None = ...
    usage: Usage | None = ...

# NotScoredCode (lugos.evals._domain.score)
NotScoredCode: TypeAlias = Literal["not_applicable", "output_invalid", "judge_failed", "scorer_failed"]

# PairwiseCompare (lugos.evals._runtime.judge)
PairwiseCompare: TypeAlias = Callable[[PairwiseInput], Awaitable[PairwiseResult]]

# PairwiseInput (lugos.evals._runtime.judge)
@dataclass(frozen=True, slots=True, kw_only=True)
class PairwiseInput:
    """What a pairwise comparison judges: the input, and the baseline and candidate outputs."""
    input: str
    baseline: JsonValue | Absent
    candidate: JsonValue | Absent
    ...

# PairwiseResult (lugos.evals._runtime.judge)
PairwiseResult: TypeAlias = PairwiseVerdicts | NotScored

# PairwiseVerdict (lugos.evals._runtime.judge)
PairwiseVerdict: TypeAlias = Literal["baseline", "candidate", "tie"]

# PairwiseVerdicts (lugos.evals._runtime.judge)
@dataclass(frozen=True, slots=True, kw_only=True)
class PairwiseVerdicts:
    """The verdict both orders agree on, else a tie, and each order's verdict mapped back."""
    verdict: PairwiseVerdict
    raw: tuple[PairwiseVerdict, PairwiseVerdict]
    ...

# Passage (lugos.evals._domain.passages)
@dataclass(frozen=True, slots=True, kw_only=True)
class Passage:
    """A retrieved passage, as the retrieval tool returns it."""
    id: str
    document_id: str
    content: str
    similarity: float
    source: Mapping[str, JsonValue]
    ...

# ReportComparison (lugos.evals._domain.comparison)
@dataclass(frozen=True, slots=True, kw_only=True)
class ReportComparison:
    """The comparison per scorer, and the case ids and scorer names found in one report only."""
    scorers: Mapping[str, ScorerComparison]
    unpaired_cases: Unpaired
    unpaired_scorers: Unpaired
    ...

# RunCase (lugos.evals._domain.cases)
@dataclass(frozen=True, slots=True, kw_only=True)
class RunCase(EvalCase):
    """A case recorded from a run: its input, and the output and trajectory it expects.

    A text-only input is its text; an input with media parts keeps its parts, URLs included.
    """
    input: RunInput
    ...

# ScoreResult (lugos.evals._domain.score)
ScoreResult: TypeAlias = Scored | NotScored

# Scored (lugos.evals._domain.score)
@dataclass(frozen=True, slots=True, kw_only=True)
class Scored:
    """A score in [0, 1]. A judge adds its reasoning (`explanation`), `label` and `usage`."""
    score: float
    explanation: str | None = ...
    label: str | None = ...
    usage: Usage | None = ...

# ScoredAgent (lugos.evals._runtime.online)
class ScoredAgent:
    """An agent whose ended runs are scored; `flush()` returns once no scoring is pending."""
    def __init__(self, agent: RunnableAgent, scorers: Sequence[Scorer[EvalCase]], sample: Callable[[ScorerInput[EvalCase]], bool], sink: Callable[[Sequence[Feedback]], Awaitable[None] | None], clock: Clock, link: Callable[[str], FeedbackLink] | None, max_pending: int, on_error: Callable[[BaseException], None] | None, on_drop: Callable[[str], None] | None) -> None:
        """Keep the agent and the options; use `scored_agent`."""
        ...
    
    @property
    def name(self) -> str:
        """The inner agent's name."""
        ...
    
    def run(self, input: RunInput | None = ..., *, context: object = ..., signal: AbortSignal | None = ..., model: ModelPort | None = ..., resume: SerializedRunState | None = ..., approvals: Approvals | None = ..., conversation: Conversation | None = ..., durable: SavePort | None = ...) -> RunHandle:
        """Run the inner agent with the same options; its events are re-yielded unchanged.

        Closing the iteration early aborts the inner run through a signal of the scored agent's
        own, never the caller's `signal`, and that run is not scored.
        """
        ...
    
    async def flush(self) -> None:
        """Return once no scoring is pending."""
        ...

# ScoredRun (lugos.evals._domain.score)
@dataclass(frozen=True, slots=True, kw_only=True)
class ScoredRun:
    """A run to score: its events and the `RunResult` folded from them."""
    events: Sequence[AgentEvent]
    result: RunResult
    ...

# Scorer (lugos.evals._runtime.scorers)
@dataclass(frozen=True, slots=True, kw_only=True)
class Scorer(Generic[Case_contra]):
    """A named scorer. `score` scores one run of a case, or reports it as not scored."""
    name: str
    score: Callable[[ScorerInput[Case_contra]], Awaitable[ScoreResult]]
    ...

# ScorerComparison (lugos.evals._domain.comparison)
@dataclass(frozen=True, slots=True, kw_only=True)
class ScorerComparison:
    """One scorer over the cases scored in both reports.

    The mean difference (candidate - base), the cases improved and regressed, the two-sided
    sign-test p-value and, on request, a bootstrap interval.
    """
    pairs: int
    mean_difference: float | None
    improved: tuple[str, ...]
    regressed: tuple[str, ...]
    sign_test_p: float
    interval: tuple[float, float] | None = ...

# ScorerInput (lugos.evals._domain.score)
@dataclass(frozen=True, slots=True, kw_only=True)
class ScorerInput(ScoredRun, Generic[Case_co]):
    """What a scorer receives: the case and the run of that case."""
    case: Case_co
    ...

# ScorerSummary (lugos.evals._domain.report)
@dataclass(frozen=True, slots=True, kw_only=True)
class ScorerSummary:
    """One scorer over the set: the mean of its scored cases (None when none), and the counts."""
    mean: float | None
    scored: int
    not_scored: int
    ...

# SuiteStats (lugos.evals._domain.report)
@dataclass(frozen=True, slots=True, kw_only=True)
class SuiteStats:
    """One scorer over the suite: `pass_at_k[k - 1]` and `pass_hat_k[k - 1]` for k = 1 … trials."""
    mean: float | None
    standard_error: float | None
    wilson: tuple[float, float] | None = ...
    pass_at_k: tuple[float | None, ...]
    pass_hat_k: tuple[float | None, ...]

# SummaryInput (lugos.evals._runtime.golden_set)
@dataclass(frozen=True, slots=True, kw_only=True)
class SummaryInput(ScorerInput[Case_co]):
    """What a summary scorer receives for each run: the scorer input and the run's scores."""
    scores: Mapping[str, ScoreResult]
    ...

# SummaryScorer (lugos.evals._runtime.golden_set)
@dataclass(frozen=True, slots=True, kw_only=True)
class SummaryScorer(Generic[Case_contra]):
    """A named scorer over every run of the golden set, in case then trial order."""
    name: str
    score: Callable[[Sequence[SummaryInput[Case_contra]]], Awaitable[ScoreResult]]
    ...

# ThresholdCheck (lugos.evals._domain.thresholds)
@dataclass(frozen=True, slots=True, kw_only=True)
class ThresholdCheck:
    """One scorer's threshold: its mean over scored cases, the minimum, and whether it is met.

    A scorer with no scored case has `mean` None, never passes, and has `reason`
    `"no scored case"`.
    """
    scorer: str
    minimum: float
    mean: float | None
    passed: bool
    reason: Literal["no scored case"] | None = ...

# TrajectoryEntry (lugos.evals._domain.score)
@dataclass(frozen=True, slots=True, kw_only=True)
class TrajectoryEntry:
    """One tool call the model asked for: its arguments as JSON `input`, or their text as `raw`."""
    name: str
    input: JsonValue | Absent = ...
    raw: str | None = ...

# TrajectoryOrder (lugos.evals._domain.trajectory)
TrajectoryOrder: TypeAlias = Literal["same", "anyOrder", "includes", "onlyExpected"]

# TrialScores (lugos.evals._domain.report)
@dataclass(frozen=True, slots=True, kw_only=True)
class TrialScores:
    """The scores of one trial of a case, keyed by scorer name."""
    run_id: str | None = ...
    scores: Mapping[str, ScoreResult]

# TrialStats (lugos.evals._domain.report)
@dataclass(frozen=True, slots=True, kw_only=True)
class TrialStats:
    """One scorer over the trials of a case (ADR 0014, section 7)."""
    n: int
    passes: int
    mean: float | None
    variance: float | None
    flaky: bool
    ...

# Unpaired (lugos.evals._domain.comparison)
@dataclass(frozen=True, slots=True, kw_only=True)
class Unpaired:
    """Ids or names found in the base report only, and in the candidate only."""
    base: tuple[str, ...]
    candidate: tuple[str, ...]
    ...

# abstained_correctly (lugos.evals._runtime.scorers)
def abstained_correctly(*, abstained: Callable[[ScoredRun], bool]) -> Scorer[EvalCase]:
    """Score 1 when the caller's `abstained(run)` matches the case's `should_abstain`.

    A case without `should_abstain` is not scored.
    """
    ...

# agreement (lugos.evals._domain.agreement)
def agreement(pairs: Sequence[LabelPair]) -> Agreement:
    """Return the share of pairs where judge and human agree (p_o), and Cohen's kappa.

    κ = (p_o - p_e) / (1 - p_e), where p_e is the agreement expected by chance from each rater's
    label shares. A repeated id, or no pair, raises `LugosConfigError`.
    """
    ...

# case_from_run (lugos.evals._domain.cases)
@overload
def case_from_run(*, id: str, input: RunInput, events: Sequence[AgentEvent]) -> RunCase:
    ...

# check_thresholds (lugos.evals._domain.thresholds)
def check_thresholds(report: GoldenSetReport, thresholds: Mapping[str, float]) -> tuple[ThresholdCheck, ...]:
    """Check each `{scorer: minimum}` against the report's means, sorted by scorer name.

    Not-scored cases never count as 0. A threshold naming a scorer the report lacks raises
    `LugosConfigError`.
    """
    ...

# citations_in_context (lugos.evals._runtime.scorers)
def citations_in_context(*, cited: CitedAccessor, tool: str | None = ...) -> Scorer[EvalCase]:
    """Score the share of cited passage ids retrieved in the run.

    Retrieval is the value results of `tool`, or of any tool whose result has the citation shape
    `{ abstain, passages }`. An answer that cites nothing is not scored.
    """
    ...

# compare_reports (lugos.evals._domain.comparison)
def compare_reports(base: GoldenSetReport, candidate: GoldenSetReport, *, random: Callable[[], float] | None = ..., resamples: int | None = ..., level: float = ...) -> ReportComparison:
    """Compare `candidate` with `base`; with trials, the case scores are the case means.

    `random` returns values in [0, 1); with `resamples`, it gives a bootstrap interval at
    `level`. A `resamples` that is not a positive integer, or a `level` outside (0, 1), raises
    `LugosConfigError`.
    """
    ...

# define_scorer (lugos.evals._runtime.scorers)
def define_scorer(*, name: str, score: Callable[[ScorerInput[Case]], ScoreResult | Awaitable[ScoreResult]]) -> Scorer[Case]:
    """Define a scorer; an empty name raises, and a score outside [0, 1] raises when it scores.

    Both errors are `LugosConfigError`; `score` may be synchronous or asynchronous.
    """
    ...

# define_summary_scorer (lugos.evals._runtime.golden_set)
def define_summary_scorer(*, name: str, score: Callable[[Sequence[SummaryInput[Case]]], ScoreResult | Awaitable[ScoreResult]]) -> SummaryScorer[Case]:
    """Define a summary scorer; a score outside [0, 1] raises `LugosConfigError`."""
    ...

# embedding_similarity (lugos.evals._runtime.heuristics)
def embedding_similarity(*, embedder: EmbeddingPort) -> Scorer[EvalCase]:
    """Score the cosine similarity of the output and expected texts on the caller's embedder.

    The similarity is floored at 0. A zero vector has no direction, so it is not scored.
    """
    ...

# exact_match (lugos.evals._runtime.heuristics)
def exact_match() -> Scorer[EvalCase]:
    """Score 1 when the output equals the expected output as JSON (key order free), else 0."""
    ...

# feedback_from (lugos.evals._domain.feedback)
def feedback_from(*, run_id: str, scores: Mapping[str, ScoreResult], clock: Clock, link: FeedbackLink | None = ...) -> list[Feedback]:
    """Return one record per scorer, sorted by name.

    A not-scored result without a code reads as `not_applicable`.
    """
    ...

# format_cases (lugos.evals._domain.dataset)
def format_cases(cases: Sequence[EvalCase]) -> str:
    """Write `cases` as JSONL, one case per line, which `read_cases` reads back.

    The caller writes the text where it wants: this package touches no file system.
    """
    ...

# format_comparison (lugos.evals._domain.comparison)
def format_comparison(comparison: ReportComparison) -> str:
    """Render a comparison as Markdown: one row per scorer, sorted by name, then unpaired ids."""
    ...

# format_feedback (lugos.evals._domain.feedback)
def format_feedback(records: Sequence[Feedback]) -> str:
    """Write records as JSONL, one per line; the caller writes the file."""
    ...

# format_report (lugos.evals._domain.markdown)
def format_report(report: GoldenSetReport) -> str:
    """Render `report` as Markdown.

    The case count, one row per scorer with its mean (three decimals, `no scored case` when
    none), scored and not-scored counts, then one row per case, then, when the report has
    summaries, one row per summary scorer.
    """
    ...

# includes (lugos.evals._runtime.heuristics)
def includes() -> Scorer[EvalCase]:
    """Score 1 when the output text contains the expected text, else 0.

    A value other than a string compares as its JSON text.
    """
    ...

# json_match (lugos.evals._runtime.heuristics)
def json_match(*, ignore: Sequence[str] = ...) -> Scorer[EvalCase]:
    """Score 1 when the output, parsed when it is JSON text, equals the expected output.

    The keys in `ignore` are removed at any depth on both sides first.
    """
    ...

# judge_scorer (lugos.evals._runtime.judge)
def judge_scorer(options: JudgeOptions, *, scale: JudgeScale, trajectory: bool = ...) -> Scorer[EvalCase]:
    """Return a scorer that asks a judge agent to grade the run's output against the rubric.

    The judge reads, as data, the case input, the actual output, `expected.output` and, with
    `trajectory`, the tool calls. A label scored outside [0, 1] raises `LugosConfigError`.
    """
    ...

# no_forbidden_source (lugos.evals._runtime.scorers)
def no_forbidden_source(*, forbidden: Forbidden, cited: CitedAccessor | None = ..., tool: str | None = ...) -> Scorer[EvalCase]:
    """Score 1 when no retrieved or cited passage is forbidden.

    `forbidden` lists passage ids, checked against retrieved and cited ids, or is a predicate on
    a retrieved passage; a predicate with `cited` raises `LugosConfigError`, since a cited id
    alone is not a passage.
    """
    ...

# pairwise_judge (lugos.evals._runtime.judge)
def pairwise_judge(options: JudgeOptions) -> PairwiseCompare:
    """Return a comparison of two outputs by a judge agent, run in both orders.

    The baseline is shown first, then the candidate first. A verdict counts only when both
    orders agree; otherwise it is a tie.
    """
    ...

# pairwise_scorer (lugos.evals._runtime.judge)
def pairwise_scorer(compare: PairwiseCompare, baseline_of: Callable[[Case], JsonValue | Absent]) -> Scorer[Case]:
    """Score the run's output against the case's baseline, read with the caller's `baseline_of`.

    Candidate scores 1, tie 0.5 and baseline 0. A case whose baseline is UNSET is not scored.
    """
    ...

# read_cases (lugos.evals._domain.dataset)
def read_cases(text: str) -> tuple[JsonCase, ...]:
    """Read one JSON object per line, in file order; blank lines are skipped.

    A line that is not a JSON object, has no string `id`, has a non-boolean `shouldAbstain`, an
    `expected` that is not `{ output?, trajectory? }` or repeats an `id` raises
    `LugosConfigError` naming its line (counted from 1).
    """
    ...

# regex_match (lugos.evals._runtime.heuristics)
def regex_match() -> Scorer[EvalCase]:
    """Score 1 when the output text matches the expected text read as a pattern of `re`, else 0.

    The pattern is searched for anywhere in the text. Python's dialect is not ECMAScript's
    (divergence D-24); an invalid pattern raises `re.error`.
    """
    ...

# report_from_json (lugos.evals._domain.report)
def report_from_json(value: JsonValue) -> GoldenSetReport:
    """Read a report from its JSON form; another form raises `LugosError` `wire_invalid`."""
    ...

# report_to_json (lugos.evals._domain.report)
def report_to_json(report: GoldenSetReport) -> dict[str, JsonValue]:
    """Return the reference's JSON form of a report; optional members are left out when absent."""
    ...

# run_golden_set (lugos.evals._runtime.golden_set)
async def run_golden_set(*, cases: Sequence[Case], run: Callable[[Case, int], AsyncIterable[AgentEvent] | Iterable[AgentEvent]], scorers: Sequence[Scorer[Case]], summary_scorers: Sequence[SummaryScorer[Case]] | None = ..., trials: int | None = ..., pass_at: float | None = ..., concurrency: int = ..., run_ids: bool = ...) -> GoldenSetReport:
    """Run each case `trials` times (default 1), fold its result and score it with every scorer.

    `run(case, trial)` gives a run's events: an agent's run handle, or recorded events. A trial
    passes at a score of at least `pass_at` (default 1); at most `concurrency` runs or scorings
    are in flight; `run_ids` copies each run's id into the report. Repeated case ids or scorer
    names, and invalid options, raise `LugosConfigError` before any run.
    """
    ...

# schema_valid (lugos.evals._runtime.scorers)
def schema_valid(validate: Validator[object]) -> Scorer[EvalCase]:
    """Score 1 when the run's output passes `validate`, the caller's validator, else 0.

    An absent output is validated as JSON null.
    """
    ...

# scored_agent (lugos.evals._runtime.online)
def scored_agent(agent: RunnableAgent, *, scorers: Sequence[Scorer[EvalCase]], sample: Callable[[ScorerInput[EvalCase]], bool], sink: Callable[[Sequence[Feedback]], Awaitable[None] | None], clock: Clock, link: Callable[[str], FeedbackLink] | None = ..., max_pending: int = ..., on_error: Callable[[BaseException], None] | None = ..., on_drop: Callable[[str], None] | None = ...) -> ScoredAgent:
    """Wrap `agent` so that each run ending with `run.finished` or `run.error` is scored.

    `sample(run)` chooses the runs to score (no default rate); the scorers receive the case
    `EvalCase(id=run_id)`, and their results go to `sink` as feedback records, timed by `clock`
    and linked by `link(run_id)`. At most `max_pending` scorings are pending; beyond, a run is
    dropped and reported to `on_drop`. A run interrupted for approval is scored when its resume
    ends; a run closed early is not scored. A failing scorer, sink, sample or `on_drop` goes to
    `on_error`.
    """
    ...

# trajectory_match (lugos.evals._runtime.scorers)
def trajectory_match(order: TrajectoryOrder, *, args: ArgsMode = ..., tools: Mapping[str, ArgsRule] | None = ...) -> Scorer[EvalCase]:
    """Score 1 when the run's tool calls match the case's expected trajectory, else 0.

    `args` compares each tool call's arguments; a rule in `tools`, keyed by tool name, wins over
    it. A case without an expected trajectory is not scored, with code `not_applicable`.
    """
    ...
