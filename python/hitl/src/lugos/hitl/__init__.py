# SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
# SPDX-License-Identifier: CECILL-C
"""Human-in-the-loop for lugos runs. Only the names of `__all__` are public.

Approval requests and questions to the user over an approval store, durable runs over a run store
under leases, and a run's status with its MCP and A2A task states. The managed store shapes are
generic over their state and ask slots, so that a store can hold sealed values.
"""

from ._domain.elicitation import check_elicitation, parse_elicitation
from ._domain.requests import AnswerInput, AnswerOutcome, RecordOptions
from ._domain.slots import (
    ApprovalRecordOf,
    ApprovalWriteOf,
    RunClaimOf,
    RunRecordOf,
    RunWriteOf,
    StoredRunOf,
)
from ._domain.task_status import (
    A2aTaskState,
    Failed,
    Finished,
    FinishedStopReason,
    McpTaskStatus,
    RunStatus,
    Unfinished,
    a2a_task_state,
    mcp_task_status,
    run_status,
    run_status_from_json,
    run_status_to_json,
)
from ._runtime.approvals import (
    ApprovalDesk,
    DurableRuns,
    ResumeEnded,
    ResumePending,
    ResumeReadiness,
    ResumeReady,
    ResumeUnavailable,
    ResumeUnrecorded,
    create_approvals,
)
from ._runtime.ask_tool import ask_tool
from ._runtime.managed import (
    LabelsShape,
    LifecycleShape,
    ListQueryShape,
    ManagedApprovalStoreBase,
    ManagedApprovalStoreOf,
    ManagedApprovalStoreShape,
    ManagedRunStoreBase,
    ManagedRunStoreOf,
    ManagedRunStoreShape,
    PageShape,
    PruneQueryShape,
    ScopeShape,
    SummaryShape,
)
from ._runtime.memory_run_store import MemoryRunStore, MemoryRunStoreOf, memory_run_store
from ._runtime.memory_store import (
    MemoryApprovalStore,
    MemoryApprovalStoreOf,
    memory_approval_store,
)

__all__ = [
    "A2aTaskState",
    "AnswerInput",
    "AnswerOutcome",
    "ApprovalDesk",
    "ApprovalRecordOf",
    "ApprovalWriteOf",
    "DurableRuns",
    "Failed",
    "Finished",
    "FinishedStopReason",
    "LabelsShape",
    "LifecycleShape",
    "ListQueryShape",
    "ManagedApprovalStoreBase",
    "ManagedApprovalStoreOf",
    "ManagedApprovalStoreShape",
    "ManagedRunStoreBase",
    "ManagedRunStoreOf",
    "ManagedRunStoreShape",
    "McpTaskStatus",
    "MemoryApprovalStore",
    "MemoryApprovalStoreOf",
    "MemoryRunStore",
    "MemoryRunStoreOf",
    "PageShape",
    "PruneQueryShape",
    "RecordOptions",
    "ResumeEnded",
    "ResumePending",
    "ResumeReadiness",
    "ResumeReady",
    "ResumeUnavailable",
    "ResumeUnrecorded",
    "RunClaimOf",
    "RunRecordOf",
    "RunStatus",
    "RunWriteOf",
    "ScopeShape",
    "StoredRunOf",
    "SummaryShape",
    "Unfinished",
    "a2a_task_state",
    "ask_tool",
    "check_elicitation",
    "create_approvals",
    "mcp_task_status",
    "memory_approval_store",
    "memory_run_store",
    "parse_elicitation",
    "run_status",
    "run_status_from_json",
    "run_status_to_json",
]
