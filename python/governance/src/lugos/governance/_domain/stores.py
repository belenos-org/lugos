# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""The data of managed stores (ADR 0017, sections 2 to 4), under governance's names.

They are `lugos.hitl`'s shapes, which `lugos.testing` declares again: a scope, record labels, the
queries of `list` and `prune`, a summary and a page.
"""

from typing import Literal, TypeAlias

from lugos.hitl import (
    LabelsShape,
    ListQueryShape,
    PageShape,
    PruneQueryShape,
    ScopeShape,
    SummaryShape,
)

RecordLabels: TypeAlias = LabelsShape
"""The caller's metadata on a record: string keys and values, never read by lugos."""

Scope: TypeAlias = ScopeShape
"""Where a managed store method acts: `tenant` partitions every method, an absent tenant
included; `labels` are written on the records a call creates."""

ListQuery: TypeAlias = ListQueryShape
"""A page request of `list`: closed filters on clear fields, ordered by `(updated_at, id)`."""

StoreSummary: TypeAlias = SummaryShape
"""One listed record: never its state, inputs or outputs."""

ListPage: TypeAlias = PageShape
"""A page of summaries; `cursor` is absent on the last page."""

PruneQuery: TypeAlias = PruneQueryShape
"""Which records `prune` deletes: those last written before a finite `before`."""

StoreKind: TypeAlias = Literal["run", "approval", "conversation"]
"""A managed store's kind, as audit entries name it."""
