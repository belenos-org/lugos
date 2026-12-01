// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The public API of @lugos/ag-ui. Only what this file exports is public.

export type { AguiMessage, AguiResumeEntry, AguiRunInput } from './domain/input.ts'
export type {
  AguiActivity,
  AguiEventsOptions,
  AguiPendingRequest,
  RecordedInterrupts,
} from './domain/mapping.ts'
export { aguiEvents } from './domain/mapping.ts'
export { aguiHandler } from './runtime/handler.ts'
export type {
  AguiHandlerOptions,
  AguiPending,
  AguiRequestContext,
  AguiResume,
  AguiStart,
  AguiStartContext,
  AguiUnrecorded,
  Awaitable,
  InterruptEvent,
} from './runtime/options.ts'
