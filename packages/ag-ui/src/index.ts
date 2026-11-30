// SPDX-License-Identifier: CECILL-C
// The public API of @lugos/ag-ui. Only what this file exports is public.

export type { AguiMessage, AguiResumeEntry, AguiRunInput } from './domain/input.ts'
export type { AguiEventsOptions, RecordedInterrupts } from './domain/mapping.ts'
export { aguiEvents } from './domain/mapping.ts'
export { aguiHandler } from './runtime/handler.ts'
export type {
  AguiActivity,
  AguiHandlerOptions,
  AguiPending,
  AguiRequestContext,
  AguiResume,
  AguiStart,
  AguiStartContext,
  Awaitable,
  InterruptEvent,
} from './runtime/options.ts'
