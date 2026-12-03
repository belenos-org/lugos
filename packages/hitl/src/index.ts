// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The public API of @lugos/hitl. Only what this file exports is public.

export type { Parsed } from './domain/elicitation.ts'
export { checkElicitation, parseAsk as parseElicitation } from './domain/elicitation.ts'
export type { AnswerInput, InterruptEvent, RecordOptions } from './domain/requests.ts'
export type {
  A2aTaskState,
  FinishedStopReason,
  McpTaskStatus,
  RunStatus,
} from './domain/task-status.ts'
export { a2aTaskState, mcpTaskStatus, runStatus } from './domain/task-status.ts'
export type {
  AnswerOutcome,
  ApprovalDesk,
  DeskOptions,
  DurableDesk,
  DurableReadiness,
  DurableRuns,
  ResumeReadiness,
} from './runtime/approvals.ts'
export { createApprovals } from './runtime/approvals.ts'
export { askTool } from './runtime/ask-tool.ts'
export type {
  ApprovalRecordOf,
  LabelsShape,
  LifecycleShape,
  ListQueryShape,
  ManagedApprovalStoreShape,
  ManagedRunStoreShape,
  PruneQueryShape,
  RunRecordOf,
  ScopeShape,
  StoredRunOf,
  SummaryShape,
} from './runtime/managed.ts'
export { memoryRunStore } from './runtime/memory-run-store.ts'
export type {
  ManagedMemoryApprovalStore,
  MemoryApprovalStore,
  MemoryApprovalStoreJSON,
} from './runtime/memory-store.ts'
export { memoryApprovalStore } from './runtime/memory-store.ts'
