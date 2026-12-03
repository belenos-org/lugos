// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The audit sink and the options of the audit wrappers (ADR 0017, section 6): an entry is
// awaited, and a sink failure is fail-closed, as `audit_failed`.
import { type Clock, LugosError } from '@lugos/core'
import type { AuditEntry } from '../domain/audit.ts'

/** Receives each entry; awaited, and a failure is fail-closed (`audit_failed`). */
export type AuditSink = (entry: AuditEntry) => void | Promise<void>

/** The options of the audit wrappers. */
export type AuditOptions = {
  readonly sink: AuditSink
  /** The time of each entry, `at`: required, as no file of this package reads the time. */
  readonly clock: Clock
  /** Who starts or resumes the runs, deletes or prunes: build the wrapper per request. */
  readonly actor?: string
  readonly tenant?: string
  /** `'entry'` adds free-text reasons, which are content; default `'none'`. */
  readonly content?: 'none' | 'entry'
}

/** `audit_failed`, whose `cause` is the sink's error. */
export function auditFailed(cause: unknown): LugosError {
  const reason = cause instanceof Error ? cause.message : String(cause)
  const error = new LugosError('audit_failed', `the audit sink refused an entry: ${reason}`)
  error.cause = cause
  return error
}

/**
 * Gives the sink `fields` with the time, the wrapper's actor and the tenant of `scope` (default
 * the wrapper's options; an absent tenant names none), and awaits it; a sink failure rejects
 * with `audit_failed`.
 */
export async function send(
  options: AuditOptions,
  fields: Omit<AuditEntry, 'at'>,
  { tenant }: { readonly tenant?: string } = options,
): Promise<void> {
  const entry: AuditEntry = {
    at: options.clock.now(),
    ...(options.actor !== undefined && { actor: options.actor }),
    ...(tenant !== undefined && { tenant }),
    ...fields,
  }
  try {
    await options.sink(entry)
  } catch (error) {
    throw auditFailed(error)
  }
}
