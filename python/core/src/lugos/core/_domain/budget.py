# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""The limits of a run."""

import math
from dataclasses import dataclass

from .usage import Usage

MEDIA_TOKENS = 2000
"""The input tokens a media part counts for when the budget sets no `media_tokens`."""


@dataclass(frozen=True, slots=True, kw_only=True)
class Budget:
    """The limits of a run.

    Token limits are totals for the whole run, checked before each model call against the counted
    usage. lugos computes no money: a cost cap is a `beforeModel` hook. `media_tokens` is what the
    input bound counts for each image or file part (default `MEDIA_TOKENS`): an estimate, since an
    image can cost more and a long PDF much more.
    """

    max_steps: int
    max_input_tokens: int | None = None
    max_output_tokens: int | None = None
    media_tokens: int | None = None


def output_allowance(budget: Budget, used: Usage, input_bound: int) -> float:
    """Return the output-token bound of a model call whose input bound is `input_bound`.

    It is the output tokens left, `math.inf` without an output limit, and 0 when the input bound
    exceeds the input tokens left. Below 1, the model call must not start.
    """
    if budget.max_input_tokens is not None and used.input_tokens + input_bound > (
        budget.max_input_tokens
    ):
        return 0
    if budget.max_output_tokens is None:
        return math.inf
    return budget.max_output_tokens - used.output_tokens
