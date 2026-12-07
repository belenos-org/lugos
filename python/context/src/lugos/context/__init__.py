# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""Compaction, tool selection and redaction of model requests. Only `__all__` is public.

Each is a middleware over the core's `prepare_model` hook: it rewrites the request a model call
sends, never the run's transcript.
"""

from ._domain.redact import Redact, RedactWhere, redact_messages, redaction
from ._runtime.compaction import CompactionMemo, CompactionView, Summary, compaction
from ._runtime.tool_selection import tool_selection

__all__ = [
    "CompactionMemo",
    "CompactionView",
    "Redact",
    "RedactWhere",
    "Summary",
    "compaction",
    "redact_messages",
    "redaction",
    "tool_selection",
]
