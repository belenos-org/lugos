// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The audited desk (ADR 0017, section 6): every recorded request, every answer (refused ones
// included), every claim, refusal and release gives an entry. `get`, `queue` and `runAgent` pass
// through.
import type { ApprovalDesk, DurableDesk, ResumeReadiness } from '@lugos/hitl'
import { answerRefs, reasonOf, recordIds } from '../domain/audit.ts'
import { type AuditOptions, send } from './audit.ts'

const isDurable = (desk: ApprovalDesk): desk is DurableDesk => 'durableRun' in desk

/**
 * `desk`, auditing each request it records (`approval.requested`, the asker as actor), each
 * answer it receives (`approval.answered`, the answering actor), each claim (`run.claimed`) or
 * refusal (`resume.refused`) of `resumeOptions`, and each `release`. A durable desk stays durable.
 * When the sink refuses `run.claimed`, the claim is released and `resumeOptions` rejects with
 * `audit_failed`; the other methods reject with it after their operation took effect.
 */
export function auditedDesk(desk: DurableDesk, options: AuditOptions): DurableDesk
export function auditedDesk(desk: ApprovalDesk, options: AuditOptions): ApprovalDesk
export function auditedDesk(desk: ApprovalDesk, options: AuditOptions): ApprovalDesk {
  const content = options.content === 'entry'
  const claimed = async <Readiness extends ResumeReadiness>(
    runId: string,
    readiness: Readiness,
  ): Promise<Readiness> => {
    const read: ResumeReadiness = readiness
    if (!read.ready) {
      const code = 'pending' in read ? 'pending' : read.reason
      await send(options, { type: 'resume.refused', runId, code })
      return readiness
    }
    try {
      await send(options, { type: 'run.claimed', runId })
    } catch (error) {
      await desk.release(runId, read.version)
      throw error
    }
    return readiness
  }
  const audited: ApprovalDesk = {
    async record(events, recordOptions) {
      const writes = await desk.record(events, recordOptions)
      const { asker } = recordOptions
      for (const { kind, record } of writes) {
        const reason = reasonOf(content, record.requestReason)
        const actor = asker !== undefined && { actor: asker }
        const ids = recordIds(record)
        await send(options, {
          type: 'approval.requested',
          ...ids,
          ...actor,
          outcome: kind,
          ...reason,
        })
      }
      return writes
    },
    async answer(requestId, input) {
      const answered = await desk.answer(requestId, input)
      const record = 'record' in answered ? answered.record : undefined
      const written = answered.kind === 'ok' ? answered.record : undefined
      const action = written?.action === 'accept' ? undefined : written?.action
      await send(options, {
        type: 'approval.answered',
        ...(record ? recordIds(record) : { requestId }),
        actor: input.actor,
        outcome: written?.status ?? answered.kind,
        ...answerRefs(written ?? {}),
        ...(action !== undefined && { code: action }),
        ...reasonOf(content, input.answer === 'denied' ? input.reason : undefined),
      })
      return answered
    },
    resumeOptions: async (runId, query) => claimed(runId, await desk.resumeOptions(runId, query)),
    async release(runId, version) {
      await desk.release(runId, version)
      await send(options, { type: 'run.released', runId })
    },
    get: (requestId) => desk.get(requestId),
    runAgent: (runId) => desk.runAgent(runId),
    queue: (query) => desk.queue(query),
  }
  if (!isDurable(desk)) return audited
  const durable: DurableDesk = {
    ...audited,
    durableRun: (runOptions) => desk.durableRun(runOptions),
    resumeOptions: async (runId, query) => claimed(runId, await desk.resumeOptions(runId, query)),
  }
  return durable
}
