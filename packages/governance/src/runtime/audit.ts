// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The audit sink and the options of the audit wrappers (ADR 0017, section 6).
import type { Clock } from '@lugos/core'
import type { AuditEntry } from '../domain/audit.ts'

/** Receives each entry; awaited, and a failure is fail-closed (`audit_failed`). */
export type AuditSink = (entry: AuditEntry) => void | Promise<void>

/** The options of the audit wrappers. */
export type AuditOptions = {
  readonly sink: AuditSink
  /** Default: the system clock. */
  readonly clock?: Clock
  /** Who starts or resumes the runs, deletes or prunes: build the wrapper per request. */
  readonly actor?: string
  readonly tenant?: string
  /** `'entry'` adds free-text reasons, which are content; default `'none'`. */
  readonly content?: 'none' | 'entry'
}
