# Guide: govern what lugos stores and decides with `@lugos/governance`

This guide prepares a multi-tenant assistant for its governance: its store adapters delete, prune and list their records per tenant, its audit trail is written as JSON lines, and its keys are held per tenant. The reference for every type is the [`@lugos/governance` README](../../packages/governance/README.md).

## The problem

An assistant serves several organisations. Each organisation decides how long its runs, approvals and conversations are kept, asks that everything about one person be deleted on request, and wants to know who approved or refused each tool call. Its security team wants stored content unreadable without the organisation's key.

The core's store ports only create, read and update records. `@lugos/governance` defines managed stores, which also delete, prune and list their records under an explicit tenant scope, and the shapes of the audit trail and of the key ring. Periods, roles and keys stay yours: lugos ships none, and makes no claim of compliance.

## A complete program

```ts runnable
import type { AuditSink, Lifecycle, PruneQuery, Scope } from '@lugos/governance'

// Your adapter's lifecycle methods; here a stand-in over a map of last-write times.
const written = new Map([
  ['run-1', 100],
  ['run-2', 300],
])
const runs: Lifecycle = {
  async delete(id) {
    return { kind: written.delete(id) ? 'ok' : 'missing' }
  },
  async prune({ before }) {
    const deleted = [...written].filter(([, at]) => at < before).map(([id]) => id)
    for (const id of deleted) written.delete(id)
    return { deleted }
  },
  async list({ limit }) {
    const items = [...written].slice(0, limit).map(([id, updatedAt]) => ({ id, updatedAt, labels: {} }))
    return { items }
  },
}

const lines: string[] = []
const sink: AuditSink = (entry) => {
  lines.push(`${JSON.stringify(entry)}\n`)
}

// Your retention job: prune what the tenant's period lets go, and audit it.
const scope: Scope = { tenant: 'A' }
const query: PruneQuery = { before: 200, limit: 100 }
const { deleted } = await runs.prune(query, scope)
await sink({ type: 'store.pruned', at: 1_000, actor: 'retention', tenant: 'A', store: 'run', count: deleted.length, before: 200 })

if (deleted.join() !== 'run-1' || lines.length !== 1) throw new Error('unexpected sweep')
```

## The steps

1. **Type your adapters as managed stores.** `ManagedRunStore`, `ManagedApprovalStore` and `ManagedConversationStore` add `delete`, `prune` and `list` to the core ports, and an optional last `scope` to every method. Store the tenant, the record labels and the time of the last write next to each record, from a clock your adapter is given.
2. **Pass the tenant explicitly.** A record written under tenant `A` is invisible under `B` and unscoped; an absent tenant is its own partition. lugos never derives a tenant from a request.
3. **Label records by subject.** Record labels such as `{ subject: user.id }` are written when a record is created and let you list every record about one person.
4. **Prune from your own job.** `prune({ before, limit })` returns the ids it deleted; loop until fewer than `limit` come back. Prune runs first, then delete the approvals of each returned run id, then prune approvals and conversations.
5. **Write audit entries as JSON lines.** `JSON.stringify(entry) + '\n'` escapes line breaks; the sink is yours.
6. **Hold one key per tenant.** A `KeyRing` answers `current(scope)` and `byId(id, scope)` at every operation; deleting a tenant's key makes its sealed records unreadable.

## Failure cases

- **An empty tenant, a limit outside 1 to 1,000, a non-finite time or a foreign cursor.** A managed store rejects the call; lugos's adapters reject with `LugosConfigError`.
- **A sink that throws.** The audit wrappers are fail-closed: the audited operation fails with `audit_failed`. Wrap your sink in a `try`/`catch` to fail open.
- **A key chosen by record labels.** A record may be read through a view of another subject: choose keys by tenant or key id only.
- **Records outside lugos.** Your logs, traces, backups, vector store and model cache are not managed stores: delete from them yourself.

## Next guide

The [hitl guide](hitl.md) records approval requests in an approval store and resumes runs from it, the records a managed approval store deletes, prunes and lists.
