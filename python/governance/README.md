# lugos-governance (Python)

> **Status: pre-alpha, not published.** Milestone M18, wave 3. The Python implementation of [`@lugos/governance`](../../typescript/packages/governance/README.md), without its encrypting stores yet: scoped views of managed stores, erasure by subject, and the audit wrappers of stores, desks and agents.

**Usage tests:** [python/governance/tests/usage/](tests/usage), one complete offline program per task (type a store adapter as a managed store, keep tenants apart and forget a subject, audit who decided what, write audit entries as JSON lines).

## Purpose

Gives an application that embeds lugos the mechanisms its governance needs ([ADR 0017](../../docs/decisions/0017-governance-mechanisms.md)): delete a record, prune records by age, list them with closed filters, separate tenants and record who decided what.

- **Outside the core.** A managed store is an adapter of a core store port (`RunStore`, `ApprovalStore`, `ConversationStore`) that also implements `delete`, `prune` and `list`, each method taking a keyword `scope`. It goes wherever a store goes today; the core does not change. The memory stores of `lugos-hitl` and `lugos-testing` are managed stores.
- **Mechanisms, not policies.** lugos ships no retention period, sweep, timer, role, key or default tenant: when to prune, what to keep and who may delete are yours.
- **No claim of compliance.** lugos is a library: the obligations of a regulation fall on whoever controls, provides or deploys a system. lugos makes no claim of compliance or certification.
- **Depends on `lugos-core` and `lugos-hitl`.**

## Install

Not published yet; the distribution names are working names, TBD. Once published:

```sh
pip install lugos-governance lugos-hitl lugos-core  # names TBD, not published
```

It needs Python 3.11 or later, and no dependency outside lugos.

## Example

```python runnable
import asyncio
import json

from lugos.core import ConversationExchange
from lugos.governance import (
    AuditOptions,
    audit_entry_to_json,
    audited,
    forget,
    ForgetStores,
    scoped,
)
from lugos.testing import fixed_clock, memory_conversation_store


async def main() -> None:
    lines: list[str] = []
    audit = AuditOptions(
        sink=lambda entry: lines.append(json.dumps(audit_entry_to_json(entry))),
        clock=fixed_clock(1_000),
        actor="ops",
    )
    conversations = audited(memory_conversation_store(fixed_clock(0)), audit)
    # One view per request, where the tenant and the subject are known.
    view = scoped(conversations, {"tenant": "acme", "labels": {"subject": "ada"}})
    await view.append("thread-1", ConversationExchange(run_id="r1", input="Hi", output="Hello"))
    forgotten = await forget(
        ForgetStores(conversations=conversations),
        labels={"subject": "ada"},
        scope={"tenant": "acme"},
    )
    assert forgotten.conversations == ["thread-1"]
    assert json.loads(lines[0])["type"] == "store.deleted"


asyncio.run(main())
```

## API surface

Everything public is listed in `lugos.governance.__all__`; the snapshot is [python/api/governance.pyi](../api/governance.pyi). The entries and their fields are the reference's: see [`@lugos/governance`](../../typescript/packages/governance/README.md).

- `scoped(store, scope)`: a view of a managed store bound to a `Scope` (a tenant and the `RecordLabels` written on new records): `RunStoreView`, `ApprovalStoreView` or `ConversationStoreView`, each with its core port's methods and the lifecycle methods (`ScopedLifecycle`), none taking a scope. Scoping a view again raises `LugosConfigError`.
- `forget(stores, *, labels, scope=None)`: deletes every record whose labels include `labels` from the `ForgetStores` (runs first, then approvals, then conversations) and returns the ids per kind (`Forgotten`); empty labels raise `LugosConfigError`.
- `audited(store, options)`: the store, whose `delete` gives a `store.deleted` entry and whose `prune` a `store.pruned` entry, with the tenant of the call's scope (`AuditedRunStore`, `AuditedApprovalStore`, `AuditedConversationStore`).
- `audited_desk(desk, options)`: an `AuditedDesk`, a desk that audits each request recorded, each answer (refused ones included), each claim, refusal and release; a durable desk stays durable.
- `audited_agent(agent, options)`: an `AuditedAgent`, whose runs give `run.started`, `approval.applied`, `hook.decision`, `approval.raised` and `run.ended` entries, each accepted before its event is yielded. `agent` is any `AuditableAgent`: a name and core's `run` signature.
- `AuditOptions(sink, clock, actor=None, tenant=None, content="none")`: the `AuditSink` receives each `AuditEntry` and is awaited; a failure is fail-closed, as `LugosError` `audit_failed`. Free-text reasons are written only with `content="entry"`. An `AuditEntry` is a dict of strings, numbers and booleans with snake_case keys; `audit_entry_to_json(entry)` gives the reference's JSON form, camelCase keys in the reference's order (divergence D-31).
- Store shapes: `Lifecycle`, `ManagedRunStore`, `ManagedApprovalStore`, `ManagedConversationStore`, with `ListQuery`, `ListPage`, `StoreSummary` and `PruneQuery`; generic over their slots, `ManagedRunStoreOf` and `ManagedApprovalStoreOf`, over the records `RunRecordOf`, `RunWriteOf`, `StoredRunOf`, `RunClaimOf`, `ApprovalRecordOf` and `ApprovalWriteOf` (`lugos.hitl`'s). A Python managed store has no `kind`: the wrappers tell a run store by `acquire` and an approval store by `claim_run` (divergence D-30).

## Non-goals

- No encrypting store yet: `encrypted` and its key ring come with the next task of M18.
- No retention period, sweep, timer, role or default tenant: lugos provides the mechanisms, the application its policies.
- No storage engine, no network call of its own and no telemetry; entries hold no content by default.

## Licence

CeCILL-C, as the rest of lugos ([LICENSE](LICENSE), [LICENSE.fr](LICENSE.fr)).
