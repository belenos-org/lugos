// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The public API of @lugos/core. Only what this file exports is public.

export type { Budget } from './domain/budget.ts'
export { MEDIA_TOKENS } from './domain/budget.ts'
export type {
  ApprovalAnswer,
  ApprovalRequest,
  Approvals,
  AuthorizationRef,
  CallApproval,
  Decision,
  Elicitation,
  HookName,
  PartyRef,
  RunParties,
} from './domain/decision.ts'
export type { SerializableError } from './domain/errors.ts'
export { LugosConfigError, LugosError } from './domain/errors.ts'
export type { AgentEvent, StopReason } from './domain/events.ts'
export type { Filter, FilterClause } from './domain/filter.ts'
export { matchesFilter } from './domain/filter.ts'
export type { JsonSchema, JsonValue } from './domain/json.ts'
export type {
  AssistantMessage,
  ContentPart,
  FilePart,
  ImagePart,
  Message,
  ProviderDataPart,
  RunInput,
  SystemMessage,
  TextPart,
  ToolCallPart,
  ToolMessage,
  ToolResultPart,
  UserMessage,
} from './domain/messages.ts'
export type {
  FinishReason,
  ModelRequest,
  ModelStreamPart,
  PreparedRequest,
  ResponseFormat,
  ToolChoice,
  ToolSpec,
} from './domain/model-call.ts'
export { requestByteLength } from './domain/model-call.ts'
export type { RunResult } from './domain/run-result.ts'
export { resultFromEvents } from './domain/run-result.ts'
export type {
  CheckpointPoint,
  ConversationExchange,
  SerializedRunState,
} from './domain/run-state.ts'
export type {
  Effect,
  ToolCall,
  ToolContent,
  ToolElicitation,
  ToolError,
  ToolErrorCode,
  ToolResult,
} from './domain/tool-call.ts'
export {
  isToolContent,
  isToolElicitation,
  isToolError,
  toolContent,
  toolElicitation,
  toolError,
} from './domain/tool-call.ts'
export type { JournalEntry, RunEnd, Save, ToolOutcome } from './domain/transition.ts'
export type { ReportedUsage, Usage } from './domain/usage.ts'
export { addUsage } from './domain/usage.ts'
export type {
  ApprovalRecord,
  ApprovalStatus,
  ApprovalStore,
  ApprovalUpdate,
  ApprovalWrite,
  RunClaim,
  StoredRun,
} from './ports/approval-store.ts'
export type { Clock, IdGen } from './ports/clock.ts'
export type { ConversationStore } from './ports/conversation-store.ts'
export type { EmbeddingPort, EmbeddingRequest, EmbeddingResponse } from './ports/embedding.ts'
export type {
  Authorize,
  AuthorizeRequest,
  Middleware,
  PrepareContext,
  StepContext,
} from './ports/middleware.ts'
export type { ModelPort } from './ports/model.ts'
export type { Lease, RunRecord, RunStore, RunWrite, SavePort } from './ports/run-store.ts'
export type { ApprovalPredicate, Tool, ToolContext } from './ports/tool.ts'
export type {
  TranscriptionPort,
  TranscriptionRequest,
  TranscriptionResponse,
  TranscriptionSegment,
} from './ports/transcription.ts'
export type { VectorHit, VectorPort, VectorRecord } from './ports/vector.ts'
export type { Agent, AgentConfig, OutputSchema, RunOptions } from './runtime/agent.ts'
export { defineAgent } from './runtime/agent.ts'
export { randomIds } from './runtime/ids.ts'
export type { RunHandle } from './runtime/run-handle.ts'
