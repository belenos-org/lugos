# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""The core's store records with typed slots (ADR 0021, section 5), declared structurally.

`RunRecordOf[S]` is `RunRecord` whose state slot has the type `S`, and so on: with `JsonValue`
slots a store can hold sealed values. The core's own records fit them at `SerializedRunState` and
`Elicitation`. Python classes are nominal, so these are protocols of read-only (`Final`) fields,
which `lugos.testing` declares again with no dependency between the two distributions; a record
that a memory store copies is a dataclass, as the core's are. This closes divergence D-19 (M18).
"""

from collections.abc import Sequence
from dataclasses import Field
from typing import ClassVar, Final, Literal, Protocol, TypeVar

from lugos.core import (
    Absent,
    ApprovalAction,
    ApprovalStatus,
    Effect,
    JournalEntry,
    JsonValue,
    Lease,
    OutcomeUnknown,
    RunEnd,
    RunStatus,
)

S_co = TypeVar("S_co", covariant=True)
A_co = TypeVar("A_co", covariant=True)


class RunRecordOf(Protocol[S_co]):
    """`RunRecord` with a state slot of type `S_co`, a dataclass."""

    __dataclass_fields__: ClassVar[dict[str, Field[object]]]
    run_id: Final[str]
    state: Final[S_co]
    status: Final[RunStatus]
    version: Final[int]
    journal: Final[Sequence[JournalEntry]]
    end: Final[RunEnd | None]
    lease: Final[Lease | None]


class RunWriteOf(Protocol[S_co]):
    """`RunWrite` with a state slot of type `S_co`: None keeps the state."""

    expires_at: Final[int | None]
    state: Final[S_co | None]
    status: Final[RunStatus | None]
    end: Final[RunEnd | None]
    entry: Final[JournalEntry | None]


class StoredRunOf(Protocol[S_co]):
    """`StoredRun` with a state slot of type `S_co`, a dataclass."""

    __dataclass_fields__: ClassVar[dict[str, Field[object]]]
    state: Final[S_co]
    version: Final[int]
    claimed: Final[bool]


class RunClaimOf(Protocol[S_co]):
    """The outcome of `claim_run` over `StoredRunOf[S_co]`."""

    kind: Final[Literal["ok", "conflict"]]
    run: Final[StoredRunOf[S_co]]


class ApprovalRecordOf(Protocol[A_co]):
    """`ApprovalRecord` with an elicitation slot of type `A_co`, a dataclass."""

    __dataclass_fields__: ClassVar[dict[str, Field[object]]]
    request_id: Final[str]
    run_id: Final[str]
    assignees: Final[Sequence[str]]
    created_at: Final[int]
    expires_at: Final[int]
    status: Final[ApprovalStatus]
    version: Final[int]
    call_id: Final[str | None]
    tool_name: Final[str | None]
    input: Final[JsonValue | Absent]
    effect: Final[Effect | None]
    answered_by: Final[str | None]
    answered_at: Final[int | None]
    reason: Final[str | None]
    request_reason: Final[str | None]
    edited_input: Final[JsonValue | Absent]
    elicitation: Final[A_co | None]
    content: Final[JsonValue | Absent]
    action: Final[ApprovalAction | None]
    outcome_unknown: Final[OutcomeUnknown | None]


class ApprovalWriteOf(Protocol[A_co]):
    """The outcome of `put` or `answer` over `ApprovalRecordOf[A_co]`."""

    kind: Final[Literal["ok", "conflict"]]
    record: Final[ApprovalRecordOf[A_co]]
