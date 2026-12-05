# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""The grounding guard (ADR 0006, section 8), as the reference's.

A reply that cites a passage not retrieved in this run is discarded with guidance, including its
tool calls, and the model tries again.
"""

from collections.abc import Callable, Sequence

from lugos.core import AssistantMessage, Decision, Guide, Middleware, Proceed, StepContext

from .._domain.grounding import grounding_feedback, retrieved_ids, ungrounded


def grounded_citations(
    *,
    cited: Callable[[AssistantMessage], Sequence[str]],
    tool: str = "search",
    feedback: Callable[[Sequence[str]], str] | None = None,
) -> Middleware:
    """Return a middleware whose `after_model` hook guides the model on an ungrounded citation.

    A citation is ungrounded when no earlier result of `tool` in this run returned its passage
    id. `cited` gives the passage ids a reply cites: the application decides where its citations
    live. `feedback` writes the guidance from the distinct ungrounded ids, in citation order. A
    citation in the same reply as its search is not grounded yet, and a truncated result
    retrieves nothing. It checks grounding only: which reply means abstaining is the
    application's rule.
    """

    def after_model(ctx: StepContext, reply: AssistantMessage) -> Decision:
        ids = ungrounded(cited(reply), retrieved_ids(ctx.messages, tool))
        if not ids:
            return Proceed()
        return Guide(feedback=grounding_feedback(ids, tool) if feedback is None else feedback(ids))

    return Middleware(after_model=after_model)
