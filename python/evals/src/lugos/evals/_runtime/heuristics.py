# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""Heuristic scorers (ADR 0014, section 10).

Each compares the run's output with the case's `expected.output`; a case without one is not
scored.
"""

import math
import re
from collections.abc import Callable, Sequence

from lugos.core import (
    UNSET,
    AbortController,
    Absent,
    EmbeddingPort,
    EmbeddingRequest,
    JsonValue,
    json_text,
)

from .._domain.json import parse
from .._domain.score import EvalCase, NotScored, Scored, ScoreResult, ScorerInput
from .._domain.trajectory import equal
from .scorers import Scorer, define_scorer


def _binary(passed: bool) -> ScoreResult:
    return Scored(score=1 if passed else 0)


def _against_expected(
    name: str, compare: Callable[[JsonValue | Absent, JsonValue], bool]
) -> Scorer[EvalCase]:
    def score(input: ScorerInput[EvalCase]) -> ScoreResult:
        expected = input.case.expected
        if expected is None or expected.output is UNSET:
            reason = f"case {input.case.id} has no expected output"
            return NotScored(not_scored=reason, code="not_applicable")
        return _binary(compare(input.result.output, expected.output))

    return define_scorer(name=name, score=score)


def _text(value: JsonValue | Absent) -> str:
    """Return a JSON value as text: a string as is, anything else as its JSON text."""
    if isinstance(value, str):
        return value
    return json_text(None if value is UNSET else value)


def _json(value: JsonValue | Absent, read: bool = False) -> JsonValue | Absent:
    """Return the output as JSON data, its text parsed when `read` is set, or UNSET."""
    if read and isinstance(value, str):
        try:
            return parse(value)
        except ValueError:
            return UNSET
    return value


def _without(value: JsonValue, keys: frozenset[str]) -> JsonValue:
    if isinstance(value, list):
        return [_without(item, keys) for item in value]
    if isinstance(value, dict):
        return {key: _without(item, keys) for key, item in value.items() if key not in keys}
    return value


def exact_match() -> Scorer[EvalCase]:
    """Score 1 when the output equals the expected output as JSON (key order free), else 0."""

    def compare(actual: JsonValue | Absent, expected: JsonValue) -> bool:
        return actual is not UNSET and equal(actual, expected)

    return _against_expected("exactMatch", compare)


def includes() -> Scorer[EvalCase]:
    """Score 1 when the output text contains the expected text, else 0.

    A value other than a string compares as its JSON text.
    """
    return _against_expected("includes", lambda actual, expected: _text(expected) in _text(actual))


def json_match(*, ignore: Sequence[str] = ()) -> Scorer[EvalCase]:
    """Score 1 when the output, parsed when it is JSON text, equals the expected output.

    The keys in `ignore` are removed at any depth on both sides first.
    """
    keys = frozenset(ignore)

    def compare(actual: JsonValue | Absent, expected: JsonValue) -> bool:
        output = _json(actual, True)
        return output is not UNSET and equal(_without(output, keys), _without(expected, keys))

    return _against_expected("jsonMatch", compare)


def regex_match() -> Scorer[EvalCase]:
    """Score 1 when the output text matches the expected text read as a pattern of `re`, else 0.

    The pattern is searched for anywhere in the text. Python's dialect is not ECMAScript's
    (divergence D-24); an invalid pattern raises `re.error`.
    """

    def compare(actual: JsonValue | Absent, expected: JsonValue) -> bool:
        return re.search(_text(expected), _text(actual)) is not None

    return _against_expected("regexMatch", compare)


def _norm(vector: Sequence[float]) -> float:
    return math.sqrt(sum(x * x for x in vector))


def embedding_similarity(*, embedder: EmbeddingPort) -> Scorer[EvalCase]:
    """Score the cosine similarity of the output and expected texts on the caller's embedder.

    The similarity is floored at 0. A zero vector has no direction, so it is not scored.
    """

    async def score(input: ScorerInput[EvalCase]) -> ScoreResult:
        expected = input.case.expected
        if expected is None or expected.output is UNSET:
            reason = f"case {input.case.id} has no expected output"
            return NotScored(not_scored=reason, code="not_applicable")
        values = (_text(input.result.output), _text(expected.output))
        request = EmbeddingRequest(values=values)
        response = await embedder.embed(request, AbortController().signal)
        a, b = response.embeddings
        lengths = _norm(a) * _norm(b)
        if lengths == 0:
            return NotScored(not_scored="a text embeds to a zero vector", code="not_applicable")
        cosine = sum(x * y for x, y in zip(a, b, strict=False)) / lengths
        return Scored(score=min(1.0, max(0.0, cosine)))

    return define_scorer(name="embeddingSimilarity", score=score)
