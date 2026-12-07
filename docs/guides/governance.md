# Guide: govern what lugos stores and decides with `@lugos/governance`

This guide prepares a multi-tenant support assistant for its governance: its stores keep each organisation's records apart and seal their content with the organisation's key, every approval and resume leaves an audit entry, old records are swept by your own job, and everything about one person can be deleted on request. The reference for every function is the [`@lugos/governance` README](../../typescript/packages/governance/README.md).

## The problem

An assistant serves several organisations. Each organisation decides how long its runs, approvals and conversations are kept, asks that everything about one person be deleted on request, and wants to know who approved or refused each tool call. Its security team wants stored content unreadable without the organisation's key.

The core's store ports only create, read and update records. `@lugos/governance` adds the mechanisms: managed stores that also delete, prune and list their records under an explicit tenant scope, views bound to one tenant and subject, erasure by subject, audit entries written by an audited agent, an audited desk and audited stores, and encrypting stores sealed with your keys. The policies stay yours: lugos ships no retention period, role, key, tenant or schedule. lugos is a library and makes no claim of compliance or certification: those obligations fall on whoever controls, provides or deploys a system.

## A complete program

A refund needs a person's approval. The run is started by the customer `ada` of the organisation `acme`, approved by `bob`, resumed, and then `ada` asks to be forgotten.

```ts runnable
import { type AgentEvent, defineAgent, type JsonValue, type ModelStreamPart, type Tool } from '@lugos/core'
import { type AuditEntry, audited, auditedAgent, auditedDesk, encrypted, forget, type KeyRing, scoped } from '@lugos/governance'
import { createApprovals, memoryApprovalStore, memoryRunStore } from '@lugos/hitl'
import { fakeModel, memoryConversationStore, sequentialIds } from '@lugos/testing'

let now = Date.UTC(2026, 0, 1, 9)
const clock = { now: () => now }

// 1. Your keys: one AES-256-GCM key per tenant, read at every operation.
const acmeKey = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'])
const keys: KeyRing = {
  current: (scope) => {
    if (scope?.tenant !== 'acme') throw new Error('no key for this tenant')
    return { id: 'acme-1', key: acmeKey }
  },
  byId: (id) => (id === 'acme-1' ? acmeKey : undefined),
}

// 2. Your audit sink: JSON lines, awaited; a sink that throws stops what it audits.
const lines: string[] = []
const sink = (entry: AuditEntry) => {
  lines.push(`${JSON.stringify(entry)}\n`)
}

// 3. The stores, built once: your database adapters stand behind the memory stores here.
const database = {
  runs: memoryRunStore<JsonValue>({ clock }),
  approvals: memoryApprovalStore<JsonValue, JsonValue>({ clock }),
  conversations: memoryConversationStore({ clock }),
}
const audit = { sink, clock, actor: 'retention-job' }
const stores = {
  runs: audited(encrypted(database.runs, { keys }), audit),
  approvals: audited(encrypted(database.approvals, { keys }), audit),
  conversations: audited(encrypted(database.conversations, { keys }), audit),
}

// 4. Per request: views bound to the tenant and the subject, an audited desk and agent.
const scope = { tenant: 'acme', labels: { subject: 'ada' } }
const runs = scoped(stores.runs, scope)
const desk = auditedDesk(
  createApprovals({
    store: scoped(stores.approvals, scope),
    clock,
    runs: { store: runs, ids: sequentialIds('lease-'), leaseMs: 60_000 },
  }),
  { sink, clock, tenant: 'acme' },
)
const refund: Tool = {
  name: 'refund',
  description: 'Refunds an order.',
  inputSchema: { type: 'object', properties: { order: { type: 'string' } } },
  effect: 'write',
  needsApproval: true,
  execute: () => 'refunded',
}
const agentFor = (script: readonly (readonly ModelStreamPart[])[], actor: string) =>
  auditedAgent(
    defineAgent({ name: 'support', model: fakeModel(script), tools: [refund], budget: { maxSteps: 4 }, clock, ids: sequentialIds(`${actor}-`) }),
    { sink, clock, actor, tenant: 'acme' },
  )
const conversation = { store: scoped(stores.conversations, scope), id: 'ada/thread-1' }

// 5. ada asks; the refund waits for bob.
const events: AgentEvent[] = []
const asked = agentFor([[
  { type: 'tool-call', callId: 'c1', name: 'refund', input: '{"order":"A-1001"}' },
  { type: 'finish', finishReason: { unified: 'tool-calls' } },
]], 'ada').run('Please refund order A-1001.', { durable: desk.durableRun(), conversation })
for await (const event of asked) events.push(event)
await desk.record(events, { assignees: ['bob'], ttlMs: 86_400_000, asker: 'ada' })
const [request] = await desk.queue({ assignee: 'bob' })
if (request === undefined) throw new Error('no pending request')
await desk.answer(request.requestId, { actor: 'bob', answer: 'approved' })

// 6. bob resumes the run; it ends.
const ready = await desk.resumeOptions(request.runId)
if (!ready.ready) throw new Error(`not ready: ${JSON.stringify(ready)}`)
const result = await agentFor([[
  { type: 'text-delta', delta: 'Order A-1001 is refunded.' },
  { type: 'finish', finishReason: { unified: 'stop' } },
]], 'bob').run(undefined, { resume: ready.resume, approvals: ready.approvals, durable: ready.durable, conversation }).result
console.log(result.stopReason) // 'end'

// 7. The database holds ids, times and labels in clear, and no content.
const stored = JSON.stringify(await database.conversations.load('ada/thread-1', { last: 10 }, { tenant: 'acme' }))
if (stored.includes('A-1001')) throw new Error('content stored in clear')

// 8. The trail: who started, asked, answered, resumed; no tool input, message or output.
console.log(lines.map((line) => JSON.parse(line).type).join(' '))
// run.started approval.raised run.ended approval.requested approval.answered run.claimed run.started approval.applied run.ended

// 9. ada asks to be forgotten: runs first, then approvals, then conversations.
now += 3_600_000
const forgotten = await forget(stores, { labels: { subject: 'ada' }, scope: { tenant: 'acme' } })
console.log(forgotten) // { runs: [ 'ada-1' ], approvals: [ 'ada-1' ], conversations: [ 'ada/thread-1' ] }
const left = await stores.runs.list({ limit: 10, labels: { subject: 'ada' } }, { tenant: 'acme' })
if (left.items.length !== 0 || forgotten.conversations.length !== 1) throw new Error('ada is not forgotten')
if (lines.at(-1)?.includes('"store.deleted"') !== true) throw new Error('the erasure is not audited')
```

## The steps

1. **Type your adapters as managed stores.** `ManagedRunStore`, `ManagedApprovalStore` and `ManagedConversationStore` add `delete`, `prune` and `list` to the core ports, and an optional last `scope` to every method. Store the tenant, the record labels and the time of the last write next to each record, from a clock your adapter is given. Run `runStoreLifecycleContract`, `approvalStoreLifecycleContract` and `conversationStoreLifecycleContract` of `@lugos/testing/contracts` against your adapter, as the [testing guide](testing.md) shows, and `opaqueFieldContract` if it is to hold sealed values.
2. **Wrap once, in the documented order.** `scoped(audited(encrypted(store)))`: the inner store holds sealed values only, the audit sees the clear ids, and the view binds the scope last. `encrypted` needs an inner store whose state and ask slots are `JsonValue`, such as `memoryRunStore<JsonValue>`.
3. **Bind a view per request.** Where you know the tenant and the subject, `scoped(store, { tenant, labels: { subject } })` gives a store without a `scope` argument: hand it to `createApprovals`, a desk's `runs` or `RunOptions.conversation`. A record written under tenant `A` is invisible under `B` and unscoped; an absent tenant is its own partition, never a wildcard. lugos never derives a tenant from a request.
4. **Audit the agent and the desk per request.** `auditedAgent(agent, { sink, clock, actor })` writes who started or resumed a run, each hook decision other than `proceed`, each approval raised and how the run ended; `auditedDesk(desk, { sink, clock })` writes every request recorded, every answer (refused ones included), each claim, refusal and release. Entries hold no tool input, message or output; `content: 'entry'` adds the free-text reasons only.
5. **Prune from your own job.** `prune({ before, limit })` returns the ids it deleted; loop until fewer than `limit` come back. Sweep runs first (`status: ['ended', 'interrupted']` for both), then `approvals.delete(id)` for each run id returned, under the same scope, then `approvals.prune(…)` for desks without durable runs, then `conversations.prune(…)`. After that order a desk answers `missing` for a removed run, never `unrecorded`, so no decided request can be decided again.
6. **Forget a subject.** `forget({ runs, approvals, conversations }, { labels: { subject }, scope: { tenant } })` pages through each store's `list` and deletes in the same order; stop the subject's runs first.
7. **Hold your keys.** A `KeyRing` answers `current(scope)` and `byId(id, scope)` at every operation, so rotation needs no migration: new writes seal with the current key, older values open by their key id. Deleting a tenant's keys makes its sealed records unreadable.

## Failure cases

- **An empty tenant, a limit outside 1 to 1,000, a non-finite time, a foreign cursor, a `prune` without a finite `before` or a `forget` with empty labels.** The call rejects and changes nothing; lugos's adapters and wrappers reject with `LugosConfigError`.
- **A sink that throws.** The audit wrappers are fail-closed. A resume whose first entries are refused never runs: the outer stream is `run.started` then `run.error` coded `audit_failed`; release the claim with `desk.release` and resume again. A run whose sink fails mid-way is aborted and drained, and ends with `run.error` coded `audit_failed`. A desk or store method rejects with `LugosError` code `audit_failed` after its operation took effect. Wrap your sink in a `try`/`catch` to fail open.
- **A sealed value that does not open.** A changed or moved value, or a clear value where a sealed one is expected, rejects with `store_decrypt_failed`; a key id your ring does not know with `store_key_unavailable`; a key that is not AES-GCM 256-bit with `LugosConfigError`. A ring that fails at a durable run's save point ends the run with `run_store_failed`.
- **A running run deleted.** Erasure wins: the run's next write is lost and it ends with `lease_lost`.
- **What stays visible.** Ids, statuses, times, labels and tenants stay clear so that the store can filter and order, and a ciphertext's length follows its plaintext's. Choose keys by tenant or key id, never by record labels, and retire a key before it seals 2^32 values.
- **Records outside lugos.** Your logs, traces, backups, vector store and model cache are not managed stores: delete from them yourself.

## Next guide

The [hitl guide](hitl.md) records approval requests in an approval store and resumes runs from it, the records a managed approval store deletes, prunes and lists.
