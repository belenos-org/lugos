// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The audit sink (ADR 0017, section 6): one JSON-safe entry shape for the audited agent, the
// audited desk and the audited stores, with when, who, what and the ids that correlate them.
import type { Effect, HookName } from '@lugos/core'

/** One audit entry: strings, numbers and booleans only, absent fields omitted. */
export type AuditEntry = {
  readonly type:
    | 'run.started'
    | 'approval.applied'
    | 'hook.decision'
    | 'approval.raised'
    | 'run.ended'
    | 'approval.requested'
    | 'approval.answered'
    | 'run.claimed'
    | 'resume.refused'
    | 'run.released'
    | 'store.deleted'
    | 'store.pruned'
  /** The wrapper's clock, in milliseconds. */
  readonly at: number
  /** Who: the wrapper's actor, the answering actor or the asker. */
  readonly actor?: string
  readonly tenant?: string
  readonly agent?: string
  readonly runId?: string
  readonly requestId?: string
  readonly callId?: string
  readonly toolName?: string
  readonly effect?: Effect
  /** `hook.decision` only. */
  readonly hook?: HookName
  readonly store?: 'run' | 'approval' | 'conversation'
  /** The record a store entry is about. */
  readonly id?: string
  /** What happened: an answer status, a refusal, a decision kind, a stop reason, `error`, `ok`. */
  readonly outcome?: string
  /** A reason code: an error code, a not-ready reason, `decline` or `cancel`, `outcome_unknown`. */
  readonly code?: string
  readonly resumed?: boolean
  readonly count?: number
  readonly before?: number
  /** Free text, only with `content: 'entry'`. */
  readonly reason?: string
}
